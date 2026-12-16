import { isIP } from 'node:net';
import { Connection, Request, TYPES } from 'tedious';
import type { BrowseRequest, Cell, ConnectionProfile, ResultSet, RowChange, TableDetail } from '../../../packages/contracts/src/index';
import {
  BeehiveError, buildChange, quoteIdent, serial,
  type Dialect, type ExecuteOptions, type Provider, type Session,
} from '../../../packages/database-core/src/index';
import { sqlServerPlan } from '../../../packages/database-core/src/plan';
import { tlsOptions } from '../../../packages/database-core/src/tls';

const dialect: Dialect = { quote: quoteIdent, escape: "ESCAPE '\\'", emptyInsert: 'DEFAULT VALUES', placeholder: (i) => `@p${i}`, asText: (q) => `CONVERT(nvarchar(max), ${q})`, like: 'LIKE' };

function config(p: ConnectionProfile, password?: string): any {
  const tls = tlsOptions(p);
  // "server\instance" names an instance; "DOMAIN\user" signs in with a Windows account.
  const [server, instanceName] = (p.host ?? 'localhost').split('\\');
  const [first, second] = (p.username ?? '').split('\\');
  return {
    server: p.via?.host ?? server,
    authentication: second === undefined
      ? { type: 'default', options: { userName: first, password: password ?? '' } }
      : { type: 'ntlm', options: { domain: first, userName: second, password: password ?? '' } },
    options: {
      database: p.database || 'master',
      ...(instanceName && !p.via ? { instanceName } : { port: p.via?.port ?? p.port ?? 1433 }),
      encrypt: !!tls,
      // SQL Server cannot check the authority without also checking the name.
      trustServerCertificate: !tls?.rejectUnauthorized,
      cryptoCredentialsDetails: tls ? { ca: tls.ca, cert: tls.cert, key: tls.key } : {},
      ...(isIP(server) ? {} : { serverName: server }),
      connectTimeout: (p.timeoutSeconds ?? 15) * 1000, requestTimeout: 0, useUTC: true, appName: 'Beehive',
      rowCollectionOnRequestCompletion: false,
    },
  };
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
/** Values from free-form queries, written the way SQL Server shows them. */
function text(value: unknown, type: string): Cell {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const day = `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
    const time = `${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`;
    const ms = value.getUTCMilliseconds() ? `.${pad(value.getUTCMilliseconds(), 3)}` : '';
    if (type === 'Date') return day;
    return /^Time/.test(type) ? time + ms : `${day} ${time}${ms}`;
  }
  if (Buffer.isBuffer(value)) return `\\x${value.toString('hex')}`;
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
}

/** Browsing converts in the database, so dates and exact numbers arrive unrounded. */
function asShown(type: string, column: string) {
  if (/^(binary|varbinary|image|timestamp|rowversion)/i.test(type)) return column;
  const style = /^(date|time|datetime)/i.test(type) ? ', 121' : /^(float|real)/i.test(type) ? ', 3' : /money/i.test(type) ? ', 2' : '';
  return `CONVERT(nvarchar(max), ${column}${style})`;
}

class SqlServerSession implements Session {
  private lock = serial();
  private dead = false;
  private running = false;

  constructor(private connection: Connection) {
    connection.on('error', () => { this.dead = true; });
    connection.on('end', () => { this.dead = true; });
  }

  private alive() {
    if (this.dead) throw new BeehiveError('CONNECTION_LOST', 'The server closed the connection. Reconnect and try again.');
  }

  /** A parameterised query; every value is returned as text. */
  private query(sql: string, params: Cell[] = []) {
    this.alive();
    return new Promise<Cell[][]>((resolve, reject) => {
      const rows: Cell[][] = [];
      const request = new Request(sql, (error) => (error ? reject(error) : resolve(rows)));
      params.forEach((v, i) => request.addParameter(`p${i + 1}`, TYPES.NVarChar, v));
      request.on('row', (columns: any[]) => rows.push(columns.map((c) => text(c.value, c.metadata.type.name))));
      this.connection.execSql(request);
    });
  }

  /** Runs one batch as written, collecting every result it produces. */
  private batch(sql: string, maxRows: number) {
    this.alive();
    return new Promise<ResultSet[]>((resolve, reject) => {
      const results: ResultSet[] = [];
      let open: ResultSet | undefined;
      const command = sql.replace(/^(\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, '').split(/[\s(;]/)[0].toUpperCase();
      const request = new Request(sql, (error) => {
        if (error) return reject((error as any).code === 'ECANCEL' ? new BeehiveError('CANCELLED', 'Query cancelled') : error);
        resolve(results.length ? results : [{ columns: [], rows: [], affected: null, command, truncated: false }]);
      });
      request.on('columnMetadata', (metadata: any) => {
        open = { columns: (Array.isArray(metadata) ? metadata : Object.values<any>(metadata)).map((m) => m.colName), rows: [], affected: null, command: command || 'SELECT', truncated: false };
        results.push(open);
      });
      request.on('row', (columns: any[]) => {
        if (!open) return;
        if (open.rows.length < maxRows) open.rows.push(columns.map((c) => text(c.value, c.metadata.type.name)));
        else open.truncated = true;
      });
      const done = (count: number | undefined) => {
        if (open) open = undefined;
        else if (count !== undefined) results.push({ columns: [], rows: [], affected: count, command, truncated: false });
      };
      request.on('done', done);
      request.on('doneInProc', done);
      this.connection.execSqlBatch(request);
    });
  }

  listTables() {
    return this.lock(async () => (await this.query(`
      SELECT s.name, o.name, o.type FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id
      WHERE o.type IN ('U','V') AND o.is_ms_shipped = 0 ORDER BY 1, 2`))
      .map(([schema, name, type]) => ({ schema: schema!, name: name!, kind: type!.trim() === 'V' ? 'view' as const : 'table' as const })));
  }

  private async detail(schema: string, table: string): Promise<TableDetail> {
    const id = `OBJECT_ID(QUOTENAME(@p1) + N'.' + QUOTENAME(@p2))`;
    const rel = [schema, table];
    const columns = (await this.query(`
      SELECT c.name,
        t.name + CASE WHEN t.name IN ('char','varchar','binary','varbinary') THEN '(' + CASE c.max_length WHEN -1 THEN 'max' ELSE CAST(c.max_length AS varchar(10)) END + ')'
          WHEN t.name IN ('nchar','nvarchar') THEN '(' + CASE c.max_length WHEN -1 THEN 'max' ELSE CAST(c.max_length / 2 AS varchar(10)) END + ')'
          WHEN t.name IN ('decimal','numeric') THEN '(' + CAST(c.precision AS varchar(3)) + ',' + CAST(c.scale AS varchar(3)) + ')' ELSE '' END,
        c.is_nullable, d.definition,
        ISNULL((SELECT ic.key_ordinal FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
                WHERE i.is_primary_key = 1 AND i.object_id = c.object_id AND ic.column_id = c.column_id), 0)
      FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id
      LEFT JOIN sys.default_constraints d ON d.object_id = c.default_object_id
      WHERE c.object_id = ${id} ORDER BY c.column_id`, rel))
      .map(([name, type, nullable, def, pk]) => ({ name: name!, type: type!, nullable: nullable === '1', defaultValue: def, primaryKey: Number(pk) }));
    if (!columns.length) throw new BeehiveError('NOT_FOUND', `Table ${schema}.${table} was not found`);
    const indexes = new Map<string, TableDetail['indexes'][number]>();
    for (const [name, unique, column] of await this.query(`
      SELECT i.name, i.is_unique, c.name FROM sys.indexes i
      JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
      JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE i.object_id = ${id} AND i.name IS NOT NULL ORDER BY i.name, ic.key_ordinal`, rel)) {
      if (!indexes.has(name!)) indexes.set(name!, { name: name!, unique: unique === '1', columns: [] });
      indexes.get(name!)!.columns.push(column!);
    }
    const keys = new Map<string, TableDetail['foreignKeys'][number]>();
    for (const [name, refSchema, refTable, column, refColumn] of await this.query(`
      SELECT f.name, s.name, t.name, pc.name, rc.name FROM sys.foreign_keys f
      JOIN sys.foreign_key_columns k ON k.constraint_object_id = f.object_id
      JOIN sys.tables t ON t.object_id = f.referenced_object_id JOIN sys.schemas s ON s.schema_id = t.schema_id
      JOIN sys.columns pc ON pc.object_id = k.parent_object_id AND pc.column_id = k.parent_column_id
      JOIN sys.columns rc ON rc.object_id = k.referenced_object_id AND rc.column_id = k.referenced_column_id
      WHERE f.parent_object_id = ${id} ORDER BY f.name, k.constraint_column_id`, rel)) {
      if (!keys.has(name!)) keys.set(name!, { name: name!, refSchema: refSchema!, refTable: refTable!, columns: [], refColumns: [] });
      keys.get(name!)!.columns.push(column!);
      keys.get(name!)!.refColumns.push(refColumn!);
    }
    const constraints = (await this.query(`
      SELECT name, 'check', definition FROM sys.check_constraints WHERE parent_object_id = ${id}
      UNION ALL SELECT name, CASE type WHEN 'PK' THEN 'primary key' ELSE 'unique' END, type_desc FROM sys.key_constraints WHERE parent_object_id = ${id}`, rel))
      .map(([name, type, definition]) => ({ name: name!, type: type as 'check' | 'unique' | 'primary key', definition: definition! }));
    return { columns, indexes: [...indexes.values()], foreignKeys: [...keys.values()], constraints };
  }

  describeTable(schema: string, table: string) { return this.lock(() => this.detail(schema, table)); }

  completion() {
    return this.lock(async () => {
      const map = new Map<string, { schema: string; name: string; columns: string[] }>();
      for (const [schema, name, column] of await this.query(`
        SELECT TOP 20000 TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS ORDER BY 1, 2, ORDINAL_POSITION`)) {
        const key = `${schema}.${name}`;
        if (!map.has(key)) map.set(key, { schema: schema!, name: name!, columns: [] });
        map.get(key)!.columns.push(column!);
      }
      return [...map.values()];
    });
  }

  execute(sql: string, { maxRows, autoCommit }: ExecuteOptions) {
    return this.lock(async () => {
      this.running = true;
      try {
        // "GO" separates batches in SQL Server scripts; the server itself does not know the word.
        const batches = sql.split(/^[ \t]*GO[ \t]*;?[ \t]*$/im).map((b) => b.trim()).filter(Boolean)
          .map((b) => b.replace(/^begin(\s+(transaction|tran|work))?\s*;?$/i, 'BEGIN TRANSACTION'));
        if (!autoCommit) await this.batch('IF @@TRANCOUNT = 0 BEGIN TRANSACTION', 1);
        const results: ResultSet[] = [];
        for (const b of batches) results.push(...await this.batch(b, maxRows));
        const [[open]] = await this.query('SELECT @@TRANCOUNT');
        return { results, inTransaction: open !== '0' };
      } finally { this.running = false; }
    });
  }

  browse(req: BrowseRequest) {
    return this.lock(async () => {
      const { columns } = await this.detail(req.schema, req.table);
      const known = (name: string) => {
        if (!columns.some((c) => c.name === name)) throw new BeehiveError('INVALID_INPUT', `Unknown column: ${name}`);
        return `t.${quoteIdent(name)}`;
      };
      const params: Cell[] = [];
      let where = '';
      if (req.filter) {
        const { column, op, value } = req.filter;
        const q = known(column);
        if (op === 'is null' || op === 'is not null') where = ` WHERE ${q} ${op.toUpperCase()}`;
        else if (op === 'contains') {
          params.push(`%${value.replace(/[\\%_[]/g, '\\$&')}%`);
          where = ` WHERE ${dialect.asText(q)} LIKE @p1 ${dialect.escape}`;
        } else if (['=', '<>', '<', '>'].includes(op)) { params.push(value); where = ` WHERE ${q} ${op} @p1`; }
        else throw new BeehiveError('INVALID_INPUT', 'Unknown filter operator');
      }
      const order = req.sort ? [`${known(req.sort.column)} ${req.sort.descending ? 'DESC' : 'ASC'}`] : [];
      for (const c of columns.filter((c) => c.primaryKey).sort((a, b) => a.primaryKey - b.primaryKey)) {
        if (c.name !== req.sort?.column) order.push(`t.${quoteIdent(c.name)}`);
      }
      const limit = Math.min(Math.max(Math.trunc(req.limit) || 100, 1), 1000);
      const offset = Math.max(Math.trunc(req.offset) || 0, 0);
      const list = columns.map((c) => `${asShown(c.type, `t.${quoteIdent(c.name)}`)} AS ${quoteIdent(c.name)}`).join(', ');
      const rows = await this.query(`SELECT ${list} FROM ${quoteIdent(req.schema)}.${quoteIdent(req.table)} AS t${where}`
        + ` ORDER BY ${order.join(', ') || '(SELECT NULL)'} OFFSET ${offset} ROWS FETCH NEXT ${limit + 1} ROWS ONLY`, params);
      return { columns, rows: rows.slice(0, limit), hasMore: rows.length > limit, editable: columns.some((c) => c.primaryKey) };
    });
  }

  applyChanges(schema: string, table: string, changes: RowChange[]) {
    return this.lock(async () => {
      const { columns } = await this.detail(schema, table);
      const [[open]] = await this.query('SELECT @@TRANCOUNT');
      const nested = open !== '0';
      await this.batch(nested ? 'SAVE TRANSACTION beehive_edit' : 'BEGIN TRANSACTION', 1);
      try {
        for (const change of changes) {
          const s = buildChange(dialect, schema, table, columns, change);
          const [[count]] = await this.query(`${s.sql}; SELECT @@ROWCOUNT`, s.params as Cell[]);
          if (count !== '1') throw new BeehiveError('CONFLICT', 'The row changed or no longer exists. Nothing was saved.');
        }
        if (!nested) await this.batch('COMMIT', 1);
      } catch (e) {
        await this.batch(`IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION${nested ? ' beehive_edit' : ''}`, 1).catch(() => {});
        throw e;
      }
    });
  }

  applyDdl(statements: string[]) {
    return this.lock(async () => {
      await this.batch('BEGIN TRANSACTION', 1);
      try {
        for (const sql of statements) await this.batch(sql, 1);
        await this.batch('COMMIT', 1);
      } catch (e) {
        await this.batch('IF @@TRANCOUNT > 0 ROLLBACK', 1).catch(() => {});
        throw e;
      }
    });
  }

  plan(sql: string) {
    return this.lock(async () => {
      await this.batch('SET SHOWPLAN_XML ON', 1);
      try { return sqlServerPlan((await this.batch(sql, 1))[0].rows[0][0]!); }
      finally { await this.batch('SET SHOWPLAN_XML OFF', 1); }
    });
  }

  async cancel() { if (this.running) this.connection.cancel(); }

  async close() {
    this.dead = true;
    this.connection.close();
  }
}

export const provider: Provider = {
  connect(profile, password) {
    const settings = config(profile, password);
    return new Promise((resolve, reject) => {
      const connection = new Connection(settings);
      connection.connect((error) => {
        if (error) { connection.close(); reject(new BeehiveError('CONNECTION_FAILED', error.message || 'Could not connect to SQL Server')); }
        else resolve(new SqlServerSession(connection));
      });
    });
  },
};
