/** Child process owning one SQLite database. node:sqlite is synchronous, so isolating it
 *  keeps the sidecar responsive and lets a runaway query be cancelled by killing the process. */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { statSync } from 'node:fs';
import type { BrowseRequest, Cell, ResultSet, RowChange, TableDetail, TableRef } from '../../../packages/contracts/src/index';
import {
  BeehiveError, buildBrowse, buildChange, quoteIdent, type Dialect, type ExecuteOptions,
} from '../../../packages/database-core/src/index';

const dialect: Dialect = { placeholder: () => '?', asText: (q) => `CAST(${q} AS TEXT)`, like: 'LIKE' };
let db: DatabaseSync;

const cell = (v: unknown): Cell =>
  v === null ? null : v instanceof Uint8Array ? `\\x${Buffer.from(v).toString('hex')}` : String(v);

function prepare(sql: string): any {
  const s = db.prepare(sql) as any;
  s.setReadBigInts(true);
  return s;
}
const all = (sql: string, ...p: unknown[]) => prepare(sql).all(...p) as Record<string, any>[];
const blank = (sql: string) => !sql.replace(/--[^\n]*|\/\*[\s\S]*?(\*\/|$)|[;\s]/g, '');

function detail(schema: string, table: string): TableDetail {
  const columns = all('SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden <> 1', table, schema).map((c) => ({
    name: c.name as string, type: c.type as string, nullable: !c.notnull && !c.pk,
    defaultValue: cell(c.dflt_value), primaryKey: Number(c.pk),
  }));
  if (!columns.length) throw new BeehiveError('NOT_FOUND', `Table ${schema}.${table} was not found`);
  const indexes = all('SELECT * FROM pragma_index_list(?, ?)', table, schema).map((i) => ({
    name: i.name as string, unique: !!i.unique,
    columns: all('SELECT name FROM pragma_index_info(?, ?)', i.name, schema).map((c) => c.name ?? '(expression)'),
  }));
  const fks = new Map<string, TableDetail['foreignKeys'][number]>();
  for (const f of all('SELECT * FROM pragma_foreign_key_list(?, ?) ORDER BY id, seq', table, schema)) {
    const key = `fk_${f.id}`;
    if (!fks.has(key)) fks.set(key, { name: key, columns: [], refSchema: schema, refTable: f.table, refColumns: [] });
    fks.get(key)!.columns.push(f.from);
    fks.get(key)!.refColumns.push(f.to ?? '');
  }
  return { columns, indexes, foreignKeys: [...fks.values()] };
}

function listTables(): TableRef[] {
  return all(`SELECT schema, name, type FROM pragma_table_list
              WHERE type IN ('table','view','virtual') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND schema <> 'temp'
              ORDER BY schema, name`).map((t) => ({ schema: t.schema, name: t.name, kind: t.type === 'view' ? 'view' : 'table' }));
}

const methods = {
  open(file: string) {
    // Never create a new database just because a path was mistyped.
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new BeehiveError('NOT_FOUND', `No database file at ${file}`);
    db = new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
    db.prepare('SELECT count(*) FROM sqlite_schema').get(); // fails for files that are not databases
  },
  listTables,
  describeTable: detail,
  completion: () => listTables().map((t) => ({
    schema: t.schema, name: t.name,
    columns: all('SELECT name FROM pragma_table_info(?, ?)', t.name, t.schema).map((c) => c.name as string),
  })),
  execute(sql: string, { maxRows, autoCommit }: ExecuteOptions) {
    const results: ResultSet[] = [];
    let rest = sql;
    if (!autoCommit && !db.isTransaction) db.exec('BEGIN');
    while (!blank(rest)) {
      const statement = prepare(rest) as StatementSync & any;
      // SQLite's own parser tells us where the first statement ends.
      const used = statement.sourceSQL.length;
      statement.setReturnArrays(true);
      const columns: string[] = statement.columns().map((c: any) => c.name);
      const command = statement.sourceSQL.replace(/^(\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, '').split(/\s/)[0].toUpperCase();
      const rows: Cell[][] = [];
      let truncated = false;
      let affected: number | null = null;
      if (columns.length) {
        for (const row of statement.iterate()) {
          if (rows.length < maxRows) rows.push((row as unknown[]).map(cell));
          else {
            truncated = true;
            // A writing statement with RETURNING must still run to completion.
            if (command === 'SELECT') break;
          }
        }
      } else {
        const r = statement.run();
        affected = ['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH'].includes(command) ? Number(r.changes) : null;
      }
      results.push({ columns, rows, affected, command, truncated });
      rest = rest.slice(used);
    }
    return { results, inTransaction: db.isTransaction };
  },
  browse(req: BrowseRequest) {
    const { columns } = detail(req.schema, req.table);
    const q = buildBrowse(dialect, columns, req);
    const s = prepare(q.sql);
    s.setReturnArrays(true);
    const rows = (s.all(...q.params) as unknown[][]).map((r) => r.map(cell));
    return { columns, rows: rows.slice(0, q.limit), hasMore: rows.length > q.limit, editable: columns.some((c) => c.primaryKey) };
  },
  applyChanges(schema: string, table: string, changes: RowChange[]) {
    const { columns } = detail(schema, table);
    db.exec('SAVEPOINT beehive_edit'); // works both inside and outside a transaction
    try {
      for (const change of changes) {
        const s = buildChange(dialect, schema, table, columns, change);
        if (Number(prepare(s.sql).run(...s.params).changes) !== 1) {
          throw new BeehiveError('CONFLICT', 'The row changed or no longer exists. Nothing was saved.');
        }
      }
      db.exec('RELEASE beehive_edit');
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK TO beehive_edit; RELEASE beehive_edit');
      throw e;
    }
  },
  quote: quoteIdent,
};

process.on('message', ({ id, method, args }: { id: number; method: keyof typeof methods; args: unknown[] }) => {
  try {
    process.send!({ id, result: (methods[method] as (...a: unknown[]) => unknown)(...args) });
  } catch (e: any) {
    process.send!({ id, error: { code: e instanceof BeehiveError ? e.code : 'DATABASE_ERROR', message: e.message } });
  }
});
process.on('disconnect', () => process.exit(0));
