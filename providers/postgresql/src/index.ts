import pg from 'pg';
import type { BrowseRequest, ConnectionProfile, ResultSet, RowChange, TableDetail } from '../../../packages/contracts/src/index';
import {
  BeehiveError, buildBrowse, buildChange, quoteIdent, serial,
  type Dialect, type ExecuteOptions, type Provider, type Session,
} from '../../../packages/database-core/src/index';
import { tlsOptions } from '../../../packages/database-core/src/tls';

const dialect: Dialect = { quote: quoteIdent, escape: "ESCAPE '\\'", emptyInsert: 'DEFAULT VALUES', placeholder: (i) => `$${i}`, asText: (q) => `${q}::text`, like: 'ILIKE' };
/** Keep every value as the server's own text form. */
const rawTypes = { getTypeParser: () => (v: unknown) => v } as unknown as pg.CustomTypesConfig;

function config(p: ConnectionProfile, password?: string): pg.ClientConfig {
  return {
    host: p.via?.host ?? p.host, port: p.via?.port ?? p.port ?? 5432, database: p.database || 'postgres', user: p.username, password: password ?? '',
    ssl: tlsOptions(p) ?? false,
    connectionTimeoutMillis: (p.timeoutSeconds ?? 15) * 1000,
    application_name: 'Beehive', types: rawTypes,
  };
}

class PgSession implements Session {
  private status = 'I';
  private running = false;
  private lock = serial();

  constructor(private client: pg.Client, private cfg: pg.ClientConfig) {
    (client as any).connection.on('readyForQuery', (m: { status: string }) => { this.status = m.status; });
    // Without a listener a dropped server connection would crash the sidecar.
    client.on('error', () => {});
  }

  private async rows(sql: string, params: unknown[] = []) {
    return (await this.client.query({ text: sql, values: params, rowMode: 'array' })).rows as (string | null)[][];
  }

  listTables() {
    return this.lock(async () => (await this.rows(`
      SELECT n.nspname, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
      ORDER BY 1, 2`)).map(([schema, name, k]) => ({
      schema: schema!, name: name!,
      kind: k === 'v' ? 'view' as const : k === 'm' ? 'materialized view' as const : 'table' as const,
    })));
  }

  private async detail(schema: string, table: string): Promise<TableDetail> {
    const rel = [schema, table];
    const oid = `(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2)`;
    const columns = (await this.rows(`
      SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid),
             COALESCE(array_position(i.indkey::int2[], a.attnum) - array_lower(i.indkey::int2[], 1) + 1, 0)
      FROM pg_attribute a
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      LEFT JOIN pg_index i ON i.indrelid = a.attrelid AND i.indisprimary
      WHERE a.attrelid = ${oid} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, rel))
      .map(([name, type, notNull, def, pk]) => ({
        name: name!, type: type!, nullable: notNull !== 't', defaultValue: def, primaryKey: Number(pk),
      }));
    if (!columns.length) throw new BeehiveError('NOT_FOUND', `Table ${schema}.${table} was not found`);
    const indexes = (await this.rows(`
      SELECT c.relname, i.indisunique, json_agg(pg_get_indexdef(i.indexrelid, k.n, true) ORDER BY k.n)
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      CROSS JOIN LATERAL generate_series(1, i.indnkeyatts) k(n)
      WHERE i.indrelid = ${oid} GROUP BY 1, 2 ORDER BY 1`, rel))
      .map(([name, unique, cols]) => ({ name: name!, unique: unique === 't', columns: JSON.parse(cols!) as string[] }));
    const foreignKeys = (await this.rows(`
      SELECT con.conname, n.nspname, c.relname,
        (SELECT json_agg(a.attname ORDER BY k.n) FROM unnest(con.conkey) WITH ORDINALITY k(num, n)
           JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.num),
        (SELECT json_agg(a.attname ORDER BY k.n) FROM unnest(con.confkey) WITH ORDINALITY k(num, n)
           JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.num)
      FROM pg_constraint con JOIN pg_class c ON c.oid = con.confrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE con.contype = 'f' AND con.conrelid = ${oid} ORDER BY 1`, rel))
      .map(([name, refSchema, refTable, cols, refCols]) => ({
        name: name!, refSchema: refSchema!, refTable: refTable!,
        columns: JSON.parse(cols!) as string[], refColumns: JSON.parse(refCols!) as string[],
      }));
    const constraints = (await this.rows(`
      SELECT conname, contype, pg_get_constraintdef(oid) FROM pg_constraint
      WHERE conrelid = ${oid} AND contype IN ('c','u','p') ORDER BY contype, conname`, rel))
      .map(([name, type, definition]) => ({
        name: name!, definition: definition!,
        type: type === 'c' ? 'check' as const : type === 'u' ? 'unique' as const : 'primary key' as const,
      }));
    return { columns, indexes, foreignKeys, constraints };
  }

  describeTable(schema: string, table: string) { return this.lock(() => this.detail(schema, table)); }

  completion() {
    return this.lock(async () => {
      const map = new Map<string, { schema: string; name: string; columns: string[] }>();
      for (const [schema, name, column] of await this.rows(`
        SELECT table_schema, table_name, column_name FROM information_schema.columns
        WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1, 2, ordinal_position LIMIT 20000`)) {
        const key = `${schema}.${name}`;
        if (!map.has(key)) map.set(key, { schema: schema!, name: name!, columns: [] });
        map.get(key)!.columns.push(column!);
      }
      return [...map.values()];
    });
  }

  execute(sql: string, { maxRows, autoCommit }: ExecuteOptions) {
    return this.lock(async () => {
      if (!autoCommit && this.status === 'I') await this.client.query('BEGIN');
      // Rows arrive as events, so only the first maxRows of each result are ever retained.
      const kept = new Map<object, { rows: (string | null)[][]; truncated: boolean }>();
      const query = new pg.Query({ text: sql, rowMode: 'array' } as pg.QueryConfig);
      this.running = true;
      try {
        const raw = await new Promise<any>((resolve, reject) => {
          query.on('row', (row: any, result: any) => {
            let k = kept.get(result);
            if (!k) kept.set(result, (k = { rows: [], truncated: false }));
            if (k.rows.length < maxRows) k.rows.push(row); else k.truncated = true;
          });
          query.on('error', reject);
          query.on('end', resolve);
          this.client.query(query);
        });
        const results: ResultSet[] = (Array.isArray(raw) ? raw : [raw]).map((r: any) => ({
          columns: (r.fields ?? []).map((f: any) => f.name),
          rows: kept.get(r)?.rows ?? [],
          affected: r.fields?.length ? null : r.rowCount,
          command: r.command ?? '',
          truncated: kept.get(r)?.truncated ?? false,
        }));
        return { results, inTransaction: this.status !== 'I' };
      } finally {
        this.running = false;
      }
    });
  }

  /** Cancellation goes over a second connection because this one is busy. */
  async cancel() {
    if (!this.running) return;
    const other = new pg.Client(this.cfg);
    await other.connect();
    try {
      await other.query('SELECT pg_cancel_backend($1)', [(this.client as any).processID]);
    } finally {
      await other.end();
    }
  }

  browse(req: BrowseRequest) {
    return this.lock(async () => {
      const { columns } = await this.detail(req.schema, req.table);
      const q = buildBrowse(dialect, columns, req);
      const rows = await this.rows(q.sql, q.params);
      return {
        columns, rows: rows.slice(0, q.limit), hasMore: rows.length > q.limit,
        editable: columns.some((c) => c.primaryKey),
      };
    });
  }

  applyChanges(schema: string, table: string, changes: RowChange[]) {
    return this.lock(async () => {
      const { columns } = await this.detail(schema, table);
      // Inside the user's own transaction use a savepoint and leave the commit to them.
      const nested = this.status !== 'I';
      await this.client.query(nested ? 'SAVEPOINT beehive_edit' : 'BEGIN');
      try {
        for (const change of changes) {
          const s = buildChange(dialect, schema, table, columns, change);
          const r = await this.client.query(s.sql, s.params);
          if (r.rowCount !== 1) throw new BeehiveError('CONFLICT', 'The row changed or no longer exists. Nothing was saved.');
        }
        await this.client.query(nested ? 'RELEASE SAVEPOINT beehive_edit' : 'COMMIT');
      } catch (e) {
        await this.client.query(nested ? 'ROLLBACK TO SAVEPOINT beehive_edit' : 'ROLLBACK');
        throw e;
      }
    });
  }

  applyDdl(statements: string[]) {
    return this.lock(async () => {
      const nested = this.status !== 'I';
      await this.client.query(nested ? 'SAVEPOINT beehive_ddl' : 'BEGIN');
      try {
        for (const sql of statements) await this.client.query(sql);
        await this.client.query(nested ? 'RELEASE SAVEPOINT beehive_ddl' : 'COMMIT');
      } catch (e) {
        await this.client.query(nested ? 'ROLLBACK TO SAVEPOINT beehive_ddl' : 'ROLLBACK');
        throw e;
      }
    });
  }

  async close() {
    await this.cancel().catch(() => {});
    await this.client.end();
  }
}

export const provider: Provider = {
  async connect(profile, password) {
    const cfg = config(profile, password);
    const client = new pg.Client(cfg);
    await client.connect();
    return new PgSession(client, cfg);
  },
};
