/** Child process owning one SQLite database. node:sqlite is synchronous, so isolating it
 *  keeps the sidecar responsive and lets a runaway query be cancelled by killing the process. */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { statSync } from 'node:fs';
import type { BrowseRequest, Cell, ResultSet, RowChange, TableDetail, TableRef } from '../../../packages/contracts/src/index';
import {
  BeehiveError, buildBrowse, buildChange, quoteIdent, type Dialect, type ExecuteOptions,
} from '../../../packages/database-core/src/index';

const dialect: Dialect = { quote: quoteIdent, escape: "ESCAPE '\\'", emptyInsert: 'DEFAULT VALUES', placeholder: () => '?', asText: (q) => `CAST(${q} AS TEXT)`, like: 'LIKE' };
let db: DatabaseSync;
/** Set for JSON and Excel files: rows are addressed by rowid and only data statements run. */
let fileMode = false;
const DATA_COMMANDS = ['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'EXPLAIN', 'VALUES'];
const rowKey = (columns: { name: string }[]) =>
  ['rowid', '_rowid_', 'oid'].find((k) => !columns.some((c) => c.name.toLowerCase() === k))!;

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
  return { columns, indexes, foreignKeys: [...fks.values()], constraints: [] };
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
  memory() {
    fileMode = true;
    db = new DatabaseSync(':memory:');
    db.exec('BEGIN');
  },
  addTable(name: string, columns: string[], types: string[]) {
    db.exec(`CREATE TABLE ${quoteIdent(name)} (${columns.map((c, i) => `${quoteIdent(c)} ${types[i]}`).join(', ')})`);
  },
  addRows(name: string, rows: Cell[][]) {
    if (!rows.length) return;
    const insert = db.prepare(`INSERT INTO ${quoteIdent(name)} VALUES (${rows[0].map(() => '?').join(', ')})`);
    for (const row of rows) insert.run(...row);
  },
  seal() { db.exec('COMMIT'); },
  savepoint(op: 'save' | 'keep' | 'undo', name: string) {
    const release = `RELEASE ${quoteIdent(name)}`;
    db.exec(op === 'save' ? `SAVEPOINT ${quoteIdent(name)}` : op === 'keep' ? release : `ROLLBACK TO ${quoteIdent(name)}; ${release}`);
  },
  totalChanges: () => String(all('SELECT total_changes() AS n')[0].n),
  snapshot: (tables: string[]) => tables.map((table) => {
    const key = rowKey(detail('main', table).columns);
    const s = prepare(`SELECT ${key}, * FROM ${quoteIdent(table)}`);
    s.setReturnArrays(true);
    return new Map((s.all() as unknown[][]).map(([id, ...cells]) => [String(id), cells.map(cell)]));
  }),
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
      const first = statement.sourceSQL.replace(/^(\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, '').split(/[\s(]/)[0].toUpperCase();
      if (fileMode && !DATA_COMMANDS.includes(first)) {
        throw new BeehiveError('UNSUPPORTED', `${first} is not available for JSON and Excel files. Use SELECT, INSERT, UPDATE or DELETE; run BEGIN, COMMIT and ROLLBACK on their own.`);
      }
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
    const key = fileMode ? rowKey(columns) : undefined;
    // For files the rowid travels beside the rows, as their address, and fixes their order.
    const all = key ? [{ name: key, type: 'INTEGER', nullable: false, defaultValue: null, primaryKey: 1 }, ...columns] : columns;
    const q = buildBrowse(dialect, all, req);
    const s = prepare(q.sql);
    s.setReturnArrays(true);
    const fetched = (s.all(...q.params) as unknown[][]).map((r) => r.map(cell));
    const rows = fetched.slice(0, q.limit);
    const hasMore = fetched.length > q.limit;
    if (key) return { columns, rows: rows.map((r) => r.slice(1)), rowKey: key, rowKeys: rows.map((r) => r[0]), hasMore, editable: true };
    return { columns, rows, hasMore, editable: columns.some((c) => c.primaryKey) };
  },
  applyChanges(schema: string, table: string, changes: RowChange[]) {
    let { columns } = detail(schema, table);
    if (fileMode) columns = [{ name: rowKey(columns), type: 'INTEGER', nullable: false, defaultValue: null, primaryKey: 1 }, ...columns.map((c) => ({ ...c, primaryKey: 0 }))];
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
  applyDdl(statements: string[]) {
    db.exec('SAVEPOINT beehive_ddl');
    try {
      for (const sql of statements) db.exec(sql);
      db.exec('RELEASE beehive_ddl');
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK TO beehive_ddl; RELEASE beehive_ddl');
      throw e;
    }
  },
};

process.on('message', ({ id, method, args }: { id: number; method: keyof typeof methods; args: unknown[] }) => {
  try {
    process.send!({ id, result: (methods[method] as (...a: unknown[]) => unknown)(...args) });
  } catch (e: any) {
    process.send!({ id, error: { code: e instanceof BeehiveError ? e.code : 'DATABASE_ERROR', message: e.message } });
  }
});
process.on('disconnect', () => process.exit(0));
