/** What to suggest at the cursor. Pure logic, so it can be tested without the editor. */
import { family, type ProviderId } from '../../../packages/contracts/src/index';

export interface SchemaTable {
  schema: string;
  name: string;
  columns: { name: string; type?: string; primaryKey?: boolean }[];
  foreignKeys?: { columns: string[]; refTable: string; refColumns: string[] }[];
}

export interface Suggestion {
  label: string;
  kind: 'keyword' | 'table' | 'column' | 'function' | 'snippet' | 'join';
  insert: string;
  detail?: string;
  /** Lower groups are listed first. */
  group: number;
  /** The insert text holds ${1:placeholders}. */
  snippet?: boolean;
}

const KEYWORDS = ['SELECT', 'DISTINCT', 'FROM', 'WHERE', 'JOIN', 'LEFT JOIN', 'INNER JOIN', 'ON', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET',
  'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM', 'AND', 'OR', 'NOT', 'NULL', 'IS NULL', 'IS NOT NULL', 'IN', 'LIKE', 'BETWEEN', 'EXISTS',
  'AS', 'UNION ALL', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'ASC', 'DESC', 'WITH', 'BEGIN', 'COMMIT', 'ROLLBACK', 'EXPLAIN'];
const DDL = ['CREATE TABLE', 'CREATE VIEW', 'CREATE INDEX', 'ALTER TABLE', 'DROP TABLE', 'ADD COLUMN', 'PRIMARY KEY', 'FOREIGN KEY', 'REFERENCES'];

const COMMON = ['COUNT(${1:*})', 'SUM(${1:column})', 'AVG(${1:column})', 'MIN(${1:column})', 'MAX(${1:column})', 'COALESCE(${1:value}, ${2:fallback})',
  'NULLIF(${1:a}, ${2:b})', 'LOWER(${1:text})', 'UPPER(${1:text})', 'TRIM(${1:text})', 'LENGTH(${1:text})', 'ROUND(${1:number}, ${2:2})', 'ABS(${1:number})',
  'REPLACE(${1:text}, ${2:from}, ${3:to})', 'CAST(${1:value} AS ${2:type})'];
const SQLITE = ['SUBSTR(${1:text}, ${2:start}, ${3:length})', "STRFTIME(${1:'%Y-%m-%d'}, ${2:value})", "DATE(${1:'now'})", 'GROUP_CONCAT(${1:column})', 'IFNULL(${1:value}, ${2:fallback})'];
const POSTGRES = ['NOW()', "DATE_TRUNC(${1:'month'}, ${2:column})", 'TO_CHAR(${1:value}, ${2:format})', "STRING_AGG(${1:column}, ${2:', '})", 'ARRAY_AGG(${1:column})', 'SUBSTRING(${1:text}, ${2:start}, ${3:length})'];
const MYSQL = ['NOW()', 'DATE_FORMAT(${1:column}, ${2:format})', 'GROUP_CONCAT(${1:column})', 'CONCAT(${1:a}, ${2:b})', 'IFNULL(${1:value}, ${2:fallback})', 'SUBSTRING(${1:text}, ${2:start}, ${3:length})'];

const MSSQL = ['GETDATE()', 'DATEADD(${1:day}, ${2:1}, ${3:column})', 'DATEDIFF(${1:day}, ${2:from}, ${3:to})', 'ISNULL(${1:value}, ${2:fallback})', "STRING_AGG(${1:column}, ${2:', '})", 'SUBSTRING(${1:text}, ${2:start}, ${3:length})', 'LEN(${1:text})', 'CONCAT(${1:a}, ${2:b})'];

const SNIPPETS: [string, string, string][] = [
  ['sel', 'Select rows', 'SELECT ${2:*}\nFROM ${1:table}\nLIMIT ${3:100};'],
  ['ins', 'Insert a row', 'INSERT INTO ${1:table} (${2:columns})\nVALUES (${3:values});'],
  ['upd', 'Update rows', 'UPDATE ${1:table}\nSET ${2:column} = ${3:value}\nWHERE ${4:condition};'],
  ['del', 'Delete rows', 'DELETE FROM ${1:table}\nWHERE ${2:condition};'],
  ['grp', 'Count per group', 'SELECT ${2:column}, COUNT(*) AS total\nFROM ${1:table}\nGROUP BY ${2:column}\nORDER BY total DESC;'],
  ['cte', 'Common table expression', 'WITH ${1:name} AS (\n\t${2:SELECT 1}\n)\nSELECT * FROM ${1:name};'],
];

const NOT_ALIAS = new Set(['where', 'join', 'left', 'right', 'inner', 'outer', 'full', 'cross', 'on', 'group', 'order', 'limit', 'set', 'having', 'union', 'using', 'values', 'select', 'natural']);

/** Blanks out strings and comments without moving anything, so keywords inside them are ignored. */
const mask = (sql: string) => sql.replace(/'(?:[^']|'')*'?|--[^\n]*|\/\*[\s\S]*?(\*\/|$)/g, (m) => m.replace(/[^\n]/g, m[0] === "'" ? '§' : ' '));
const bare = (name: string) => name.replace(/^["`\[]|["`\]]$/g, '');

/** The statement around the cursor, and how far into it the cursor is. */
function statementAt(text: string, offset: number) {
  const clean = mask(text);
  const start = clean.lastIndexOf(';', offset - 1) + 1;
  const end = clean.indexOf(';', offset);
  return { statement: clean.slice(start, end < 0 ? undefined : end), cursor: offset - start };
}

interface Reference { table: SchemaTable; alias: string | null; }

function references(statement: string, tables: SchemaTable[]): Reference[] {
  const found: Reference[] = [];
  const name = '(?:"[^"]+"|`[^`]+`|[\\w$]+)';
  const pattern = new RegExp(`(?:\\b(?:from|join|update|into)\\s+|,\\s*)(?:(${name})\\.)?(${name})(?:\\s+(?:as\\s+)?([a-z_]\\w*))?`, 'gi');
  for (let m; (m = pattern.exec(statement));) {
    const schema = m[1] && bare(m[1]).toLowerCase(), wanted = bare(m[2]).toLowerCase();
    const table = tables.find((t) => t.name.toLowerCase() === wanted && (!schema || t.schema.toLowerCase() === schema));
    const alias = m[3] && !NOT_ALIAS.has(m[3].toLowerCase()) ? m[3] : null;
    if (table) found.push({ table, alias });
    // A keyword read as an alias ("from a join b") must still be seen by the next match.
    if (m[3] && !alias) pattern.lastIndex = m.index + m[0].length - m[3].length;
  }
  return found;
}

export type Context = 'table' | 'column' | 'member' | 'on' | 'start' | 'other';

/** Looks at the last clause keyword before the word being typed. */
export function contextAt(before: string): Context {
  const head = before.replace(/[\w$]*$/, '');
  if (/\.\s*$/.test(head)) return 'member';
  if (!head.trim()) return 'start';
  if (/\b(from|join|update|into|table)\s+$/i.test(head)) return 'table';
  if (/\bon\s+$/i.test(head)) return 'on';
  const clauses = head.match(/\b(select|from|where|on|group\s+by|order\s+by|having|set|limit|join|and|or|by|values)\b/gi);
  const last = clauses?.at(-1)?.toLowerCase().split(/\s+/)[0];
  if (last === 'from' && /,\s*$/.test(head)) return 'table';
  if (last && ['select', 'where', 'on', 'group', 'order', 'having', 'set', 'and', 'or', 'by'].includes(last)) return 'column';
  return 'other';
}

export function suggest(text: string, offset: number, tables: SchemaTable[], provider: ProviderId): Suggestion[] {
  const { statement, cursor } = statementAt(text, offset);
  const before = statement.slice(0, cursor);
  const fam = family(provider);
  const mark = fam === 'mysql' ? '`' : '"';
  const ident = (n: string) => (/^[a-z_][a-z0-9_]*$/.test(n) || (mark !== '"' && /^\w+$/.test(n)) || (fam !== 'postgresql' && /^[A-Za-z_]\w*$/.test(n))
    ? n : `${mark}${n.replaceAll(mark, mark + mark)}${mark}`);
  const used = references(statement, tables);
  const context = contextAt(before);

  const column = (t: SchemaTable, c: SchemaTable['columns'][number], group: number, prefix = ''): Suggestion => ({
    label: prefix + c.name, kind: 'column', insert: prefix + ident(c.name), group,
    detail: [c.type?.toLowerCase(), c.primaryKey ? 'key' : '', t.name].filter(Boolean).join('  '),
  });
  const table = (t: SchemaTable, group = 1): Suggestion => ({ label: t.name, kind: 'table', insert: ident(t.name), detail: t.schema, group });

  if (context === 'member') {
    const qualifier = bare(/("[^"]+"|`[^`]+`|[\w$]+)\.[\w$]*$/.exec(before)?.[1] ?? '').toLowerCase();
    const inSchema = tables.filter((t) => t.schema.toLowerCase() === qualifier);
    if (inSchema.length) return inSchema.map((t) => table(t));
    const match = used.find((r) => r.alias?.toLowerCase() === qualifier)?.table ?? tables.find((t) => t.name.toLowerCase() === qualifier);
    return match ? match.columns.map((c) => column(match, c, 1)) : [];
  }

  const out: Suggestion[] = [];
  const keywords = (group: number, list = KEYWORDS) => list.forEach((k) => out.push({ label: k, kind: 'keyword', insert: k, group }));

  if (context === 'table') {
    // After JOIN, tables linked by a foreign key come first, with the condition written out.
    if (/\bjoin\s+[\w$]*$/i.test(before)) {
      for (const link of joins(used, tables, ident)) out.push(link);
    }
    tables.forEach((t) => out.push(table(t)));
    return out;
  }

  if (context === 'on') {
    const last = used.at(-1);
    if (last) {
      for (const other of used.slice(0, -1)) {
        for (const condition of conditions(last, other, ident)) out.push({ label: condition, kind: 'join', insert: condition, detail: 'foreign key', group: 0 });
      }
    }
  }

  const aliasPrefix = (r: Reference) => (used.length > 1 ? `${r.alias ?? ident(r.table.name)}.` : '');
  if (context === 'column' || context === 'on') {
    used.forEach((r) => r.table.columns.forEach((c) => out.push(column(r.table, c, 1, aliasPrefix(r)))));
    // Nothing named yet ("SELECT |"): offer every column, after the rest.
    if (!used.length) tables.slice(0, 40).forEach((t) => t.columns.forEach((c) => out.push(column(t, c, 4))));
    const functions = [...COMMON, ...(fam === 'postgresql' ? POSTGRES : mark === '`' ? MYSQL : fam === 'sqlserver' ? MSSQL : SQLITE)];
    functions.forEach((f) => out.push({ label: f.slice(0, f.indexOf('(')), kind: 'function', insert: f, snippet: true, group: 2 }));
    keywords(3);
    return out;
  }

  if (context === 'start') SNIPPETS.forEach(([label, detail, insert]) => out.push({ label, kind: 'snippet', detail, snippet: true, group: 0,
    insert: fam === 'sqlserver' && label === 'sel' ? 'SELECT TOP ${3:100} ${2:*}\nFROM ${1:table};' : insert }));
  keywords(1);
  if (!['json', 'excel'].includes(provider)) keywords(2, DDL);
  if (context === 'other') tables.forEach((t) => out.push(table(t, 3)));
  return out;
}

/** Conditions that connect two referenced tables through a foreign key, in either direction. */
function conditions(a: Reference, b: Reference, ident: (n: string) => string) {
  const name = (r: Reference) => r.alias ?? ident(r.table.name);
  const link = (from: Reference, to: Reference) => (from.table.foreignKeys ?? [])
    .filter((f) => f.refTable.toLowerCase() === to.table.name.toLowerCase())
    .map((f) => f.columns.map((c, i) => `${name(from)}.${ident(c)} = ${name(to)}.${ident(f.refColumns[i])}`).join(' AND '));
  return [...link(a, b), ...link(b, a)];
}

function joins(used: Reference[], tables: SchemaTable[], ident: (n: string) => string): Suggestion[] {
  const out: Suggestion[] = [];
  for (const candidate of tables) {
    if (used.some((r) => r.table === candidate)) continue;
    for (const existing of used) {
      const [condition] = conditions({ table: candidate, alias: null }, existing, ident);
      if (!condition) continue;
      out.push({ label: `${candidate.name} ON ${condition}`, kind: 'join', insert: `${ident(candidate.name)} ON ${condition}`, detail: 'foreign key', group: 0 });
      break;
    }
  }
  return out;
}

/** The newest earlier query that starts with what has been typed, returned as the remainder. */
export function fromHistory(text: string, history: string[]): string | null {
  if (text.trim().length < 3) return null;
  const typed = text.toLowerCase();
  const match = history.find((q) => q.length > text.length && q.toLowerCase().startsWith(typed));
  return match ? match.slice(text.length) : null;
}
