import { connect } from 'node:net';
import { tlsOptions } from '../../../packages/database-core/src/tls';
/** MySQL and MariaDB share a wire protocol, so they share this implementation. */
import mysql from 'mysql2';
import type { BrowseRequest, Cell, ConnectionProfile, ResultSet, RowChange, TableDetail } from '../../../packages/contracts/src/index';
import {
  BeehiveError, buildBrowse, buildChange, serial,
  type Dialect, type ExecuteOptions, type Provider, type Session,
} from '../../../packages/database-core/src/index';

const dialect: Dialect = {
  quote: (n) => `\`${n.replaceAll('`', '``')}\``,
  placeholder: () => '?', asText: (q) => `CAST(${q} AS CHAR)`, like: 'LIKE',
  escape: "ESCAPE '\\\\'", emptyInsert: '() VALUES ()',
};

function options(p: ConnectionProfile, password?: string): mysql.ConnectionOptions {
  const tls = tlsOptions(p);
  return {
    host: p.host, port: p.port ?? 3306, database: p.database || undefined, user: p.username, password: password ?? '',
    ssl: tls && { ca: tls.ca, cert: tls.cert, key: tls.key, rejectUnauthorized: tls.rejectUnauthorized, verifyIdentity: p.ssl === 'verify-full' },
    // Through a tunnel the host name stays the server's, so certificate checks still apply to it.
    ...(p.via && { stream: () => connect(p.via!.port, p.via!.host) }),
    connectTimeout: (p.timeoutSeconds ?? 15) * 1000, multipleStatements: true, charset: 'utf8mb4',
  };
}

const BINARY_CHARSET = 63;
const BINARY_TYPES = new Set([16, 249, 250, 251, 252, 253, 254, 255]);

class MySqlSession implements Session {
  private lock = serial();
  private running = false;
  private inTransaction = false;
  private mariadb = false;

  constructor(private conn: mysql.Connection, private opts: mysql.ConnectionOptions, private database?: string) {
    conn.on('error', () => {}); // a dropped server connection must not crash the sidecar
    this.mariadb = String((conn as any)._handshakePacket?.serverVersion ?? '').includes('MariaDB');
  }

  private query(sql: string, values: unknown[] = []): Promise<any> {
    return new Promise((resolve, reject) => {
      this.conn.query({ sql, values, rowsAsArray: true, typeCast: (f: any) => f.string('utf8') }, (e, r) => (e ? reject(e) : resolve(r)));
    });
  }
  private rows(sql: string, values: unknown[] = []) { return this.query(sql, values) as Promise<Cell[][]>; }

  listTables() {
    return this.lock(async () => (await this.rows(`
      SELECT table_schema, table_name, table_type FROM information_schema.tables
      WHERE table_schema NOT IN ('mysql','information_schema','performance_schema','sys') ${this.database ? 'AND table_schema = ?' : ''}
      ORDER BY 1, 2`, this.database ? [this.database] : []))
      .map(([schema, name, type]) => ({ schema: schema!, name: name!, kind: type === 'VIEW' ? 'view' as const : 'table' as const })));
  }

  private async detail(schema: string, table: string): Promise<TableDetail> {
    const at = [schema, table];
    const pk = new Map((await this.rows(`SELECT column_name, ordinal_position FROM information_schema.key_column_usage
      WHERE table_schema = ? AND table_name = ? AND constraint_name = 'PRIMARY'`, at)).map(([n, i]) => [n, Number(i)]));
    const columns = (await this.rows(`SELECT column_name, column_type, is_nullable, column_default, extra FROM information_schema.columns
      WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`, at)).map(([name, type, nullable, def, extra]) => {
      // MariaDB reports defaults as SQL; MySQL reports the bare value of literal strings.
      let value = def === 'NULL' && this.mariadb ? null : def;
      if (value !== null && !this.mariadb && !extra!.includes('DEFAULT_GENERATED') && !/^-?\d+(\.\d+)?$/.test(value)) {
        value = `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
      }
      return {
        name: name!, type: extra!.includes('auto_increment') ? `${type} AUTO_INCREMENT` : type!,
        nullable: nullable === 'YES', defaultValue: value, primaryKey: pk.get(name) ?? 0,
      };
    });
    if (!columns.length) throw new BeehiveError('NOT_FOUND', `Table ${schema}.${table} was not found`);
    const indexes = new Map<string, TableDetail['indexes'][number]>();
    for (const [name, nonUnique, column] of await this.rows(`SELECT index_name, non_unique, column_name FROM information_schema.statistics
      WHERE table_schema = ? AND table_name = ? ORDER BY index_name, seq_in_index`, at)) {
      if (!indexes.has(name!)) indexes.set(name!, { name: name!, unique: nonUnique === '0', columns: [] });
      indexes.get(name!)!.columns.push(column ?? '(expression)');
    }
    const foreignKeys = new Map<string, TableDetail['foreignKeys'][number]>();
    for (const [name, column, refSchema, refTable, refColumn] of await this.rows(`
      SELECT constraint_name, column_name, referenced_table_schema, referenced_table_name, referenced_column_name
      FROM information_schema.key_column_usage WHERE table_schema = ? AND table_name = ? AND referenced_table_name IS NOT NULL
      ORDER BY constraint_name, ordinal_position`, at)) {
      if (!foreignKeys.has(name!)) foreignKeys.set(name!, { name: name!, columns: [], refSchema: refSchema!, refTable: refTable!, refColumns: [] });
      foreignKeys.get(name!)!.columns.push(column!);
      foreignKeys.get(name!)!.refColumns.push(refColumn!);
    }
    const constraints = (await this.rows(`
      SELECT DISTINCT t.constraint_name, t.constraint_type, c.check_clause FROM information_schema.table_constraints t
      LEFT JOIN information_schema.check_constraints c ON c.constraint_schema = t.constraint_schema AND c.constraint_name = t.constraint_name
      WHERE t.table_schema = ? AND t.table_name = ? AND t.constraint_type IN ('CHECK','UNIQUE','PRIMARY KEY') ORDER BY 2, 1`, at))
      .map(([name, type, clause]) => ({
        name: name!, type: type!.toLowerCase() as 'check' | 'unique' | 'primary key',
        definition: type === 'CHECK' ? `CHECK (${clause})` : `${type} (${indexes.get(name!)?.columns.join(', ') ?? ''})`,
      }));
    return { columns, indexes: [...indexes.values()], foreignKeys: [...foreignKeys.values()], constraints };
  }

  describeTable(schema: string, table: string) { return this.lock(() => this.detail(schema, table)); }

  completion() {
    return this.lock(async () => {
      const map = new Map<string, { schema: string; name: string; columns: string[] }>();
      for (const [schema, name, column] of await this.rows(`SELECT table_schema, table_name, column_name FROM information_schema.columns
        WHERE table_schema NOT IN ('mysql','information_schema','performance_schema','sys') ORDER BY 1, 2, ordinal_position LIMIT 20000`)) {
        const key = `${schema}.${name}`;
        if (!map.has(key)) map.set(key, { schema: schema!, name: name!, columns: [] });
        map.get(key)!.columns.push(column!);
      }
      return [...map.values()];
    });
  }

  execute(sql: string, { maxRows, autoCommit }: ExecuteOptions) {
    return this.lock(async () => {
      if (!autoCommit && !this.inTransaction) await this.query('START TRANSACTION');
      const results: ResultSet[] = [];
      // mysql2 does not number result sets reliably, so each new header or OK packet starts the next one.
      let fields: any[] = [];
      const next = (set: Partial<ResultSet>) => results.push({ columns: [], rows: [], affected: null, command: 'OK', truncated: false, ...set });
      this.running = true;
      try {
        await new Promise<void>((resolve, reject) => {
          const q = this.conn.query({ sql, rowsAsArray: true, typeCast: (f: any) => f.buffer() });
          q.on('fields', (f: any[] | undefined) => {
            if (!f) return;
            fields = f;
            next({ columns: f.map((x) => x.name), command: 'SELECT' });
          });
          // Rows arrive one at a time, so only the first maxRows are ever retained.
          q.on('result', (row: any) => {
            if (!Array.isArray(row)) { next({ affected: row.affectedRows }); return; }
            const set = results[results.length - 1];
            if (set.rows.length >= maxRows) { set.truncated = true; return; }
            set.rows.push(row.map((v: Buffer | null, c: number) => {
              if (v === null) return null;
              const f = fields[c];
              return f.characterSet === BINARY_CHARSET && BINARY_TYPES.has(f.columnType) ? `\\x${v.toString('hex')}` : v.toString('utf8');
            }));
          });
          q.on('error', (e: any) => reject(e.errno === 1317 ? new BeehiveError('CANCELLED', 'Query cancelled') : e));
          q.on('end', () => resolve());
        });
      } finally {
        this.running = false;
        // An OK packet carries the server's transaction flag.
        const ok: any = await this.query('DO 0').catch(() => undefined);
        this.inTransaction = !!(ok?.serverStatus & 1);
      }
      return { results, inTransaction: this.inTransaction };
    });
  }

  async cancel() {
    if (!this.running) return;
    const other = mysql.createConnection(this.opts).promise();
    try { await other.query(`KILL QUERY ${Number(this.conn.threadId)}`); } finally { await other.end(); }
  }

  browse(req: BrowseRequest) {
    return this.lock(async () => {
      const { columns } = await this.detail(req.schema, req.table);
      const q = buildBrowse(dialect, columns, req);
      const rows = await this.rows(q.sql, q.params);
      return { columns, rows: rows.slice(0, q.limit), hasMore: rows.length > q.limit, editable: columns.some((c) => c.primaryKey) };
    });
  }

  applyChanges(schema: string, table: string, changes: RowChange[]) {
    return this.lock(async () => {
      const { columns } = await this.detail(schema, table);
      const nested = this.inTransaction;
      await this.query(nested ? 'SAVEPOINT beehive_edit' : 'START TRANSACTION');
      try {
        for (const change of changes) {
          const s = buildChange(dialect, schema, table, columns, change);
          const r = await this.query(s.sql, s.params);
          if (r.affectedRows !== 1) throw new BeehiveError('CONFLICT', 'The row changed or no longer exists. Nothing was saved.');
        }
        await this.query(nested ? 'RELEASE SAVEPOINT beehive_edit' : 'COMMIT');
      } catch (e) {
        await this.query(nested ? 'ROLLBACK TO SAVEPOINT beehive_edit' : 'ROLLBACK');
        throw e;
      }
    });
  }

  /** MySQL commits each DDL statement on its own, so this cannot be atomic. */
  applyDdl(statements: string[]) {
    return this.lock(async () => { for (const sql of statements) await this.query(sql); });
  }

  async close() {
    await this.cancel().catch(() => {});
    await this.conn.promise().end().catch(() => this.conn.destroy());
  }
}

export const provider: Provider = {
  async connect(profile, password) {
    const opts = options(profile, password);
    const conn = mysql.createConnection(opts);
    await conn.promise().connect();
    return new MySqlSession(conn, opts, profile.database || undefined);
  },
};
