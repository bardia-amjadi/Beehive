import type {
  BrowseRequest, BrowseResult, Cell, ColumnInfo, CompletionTable, ConnectionProfile,
  ResultSet, RowChange, TableDetail, TableRef,
} from '../../contracts/src/index';

export interface ExecuteOptions { maxRows: number; autoCommit: boolean; }
export interface ExecuteOutput { results: ResultSet[]; inTransaction: boolean; }

/** One open connection. */
export interface Session {
  listTables(): Promise<TableRef[]>;
  describeTable(schema: string, table: string): Promise<TableDetail>;
  completion(): Promise<CompletionTable[]>;
  execute(sql: string, options: ExecuteOptions): Promise<ExecuteOutput>;
  cancel(): Promise<void>;
  /** For databases whose plans cannot be asked for with one statement. */
  plan?(sql: string): Promise<import('../../contracts/src/index').PlanNode>;
  browse(request: BrowseRequest): Promise<BrowseResult>;
  applyChanges(schema: string, table: string, changes: RowChange[]): Promise<void>;
  /** Runs generated DDL, atomically where the database allows it. */
  applyDdl(statements: string[]): Promise<void>;
  close(): Promise<void>;
}

/** The contract every database provider implements. */
export interface Provider {
  connect(profile: ConnectionProfile, password?: string): Promise<Session>;
}

export class BeehiveError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export interface Dialect {
  quote(name: string): string;
  /** ESCAPE clause naming backslash, written in this database's string syntax. */
  escape: string;
  emptyInsert: string;
  placeholder(index: number): string;
  /** Expression that renders a column as text, for "contains" searches. */
  asText(quoted: string): string;
  like: string;
}

export const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;
const qualified = (d: Dialect, schema: string, table: string) => `${d.quote(schema)}.${d.quote(table)}`;

function assertColumn(columns: ColumnInfo[], name: string) {
  if (!columns.some((c) => c.name === name)) throw new BeehiveError('INVALID_INPUT', `Unknown column: ${name}`);
}

/** Server-side paginated SELECT. Fetches one extra row to learn whether another page exists. */
export function buildBrowse(dialect: Dialect, columns: ColumnInfo[], req: BrowseRequest) {
  const params: unknown[] = [];
  let where = '';
  if (req.filter) {
    const { column, op, value } = req.filter;
    assertColumn(columns, column);
    const q = dialect.quote(column);
    if (op === 'is null' || op === 'is not null') where = ` WHERE ${q} ${op.toUpperCase()}`;
    else if (op === 'contains') {
      params.push(`%${value.replace(/[\\%_]/g, '\\$&')}%`);
      where = ` WHERE ${dialect.asText(q)} ${dialect.like} ${dialect.placeholder(1)} ${dialect.escape}`;
    } else if (['=', '<>', '<', '>'].includes(op)) {
      params.push(value);
      where = ` WHERE ${q} ${op} ${dialect.placeholder(1)}`;
    } else throw new BeehiveError('INVALID_INPUT', 'Unknown filter operator');
  }
  // Primary key as a tiebreaker keeps pages stable.
  const order: string[] = [];
  if (req.sort) {
    assertColumn(columns, req.sort.column);
    order.push(`${dialect.quote(req.sort.column)} ${req.sort.descending ? 'DESC' : 'ASC'}`);
  }
  for (const c of columns.filter((c) => c.primaryKey).sort((a, b) => a.primaryKey - b.primaryKey)) {
    if (c.name !== req.sort?.column) order.push(dialect.quote(c.name));
  }
  const limit = Math.min(Math.max(Math.trunc(req.limit) || 100, 1), 1000);
  const offset = Math.max(Math.trunc(req.offset) || 0, 0);
  const list = columns.map((c) => dialect.quote(c.name)).join(', ');
  const sql = `SELECT ${list} FROM ${qualified(dialect, req.schema, req.table)}${where}`
    + (order.length ? ` ORDER BY ${order.join(', ')}` : '') + ` LIMIT ${limit + 1} OFFSET ${offset}`;
  return { sql, params, limit };
}

/** Parameterised statement for one grid edit. Updates and deletes must name the full primary key. */
export function buildChange(dialect: Dialect, schema: string, table: string, columns: ColumnInfo[], change: RowChange) {
  const params: Cell[] = [];
  const bind = (v: Cell) => dialect.placeholder(params.push(v));
  const target = qualified(dialect, schema, table);
  const entries = (o: Record<string, Cell>) => {
    Object.keys(o).forEach((k) => assertColumn(columns, k));
    return Object.entries(o);
  };
  if (change.kind === 'insert') {
    const e = entries(change.values);
    if (!e.length) return { sql: `INSERT INTO ${target} ${dialect.emptyInsert}`, params };
    const names = e.map(([k]) => dialect.quote(k)).join(', ');
    return { sql: `INSERT INTO ${target} (${names}) VALUES (${e.map(([, v]) => bind(v)).join(', ')})`, params };
  }
  const pk = columns.filter((c) => c.primaryKey).map((c) => c.name);
  if (!pk.length || pk.some((k) => change.key[k] === undefined || change.key[k] === null)) {
    throw new BeehiveError('NOT_EDITABLE', 'Editing needs a complete, non-NULL primary key');
  }
  const where = () => pk.map((k) => `${dialect.quote(k)} = ${bind(change.key[k])}`).join(' AND ');
  if (change.kind === 'delete') return { sql: `DELETE FROM ${target} WHERE ${where()}`, params };
  const set = entries(change.values).map(([k, v]) => `${dialect.quote(k)} = ${bind(v)}`).join(', ');
  if (!set) throw new BeehiveError('INVALID_INPUT', 'Nothing to update');
  return { sql: `UPDATE ${target} SET ${set} WHERE ${where()}`, params };
}

/** Runs async work one item at a time; a connection must not interleave transactions. */
export function serial() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work);
    tail = next.catch(() => {});
    return next;
  };
}
