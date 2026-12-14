import type { Cell } from '../../contracts/src/index';
import { BeehiveError } from '../../database-core/src/index';
import type { FileDocument } from './document';

/** Numbers too long for JavaScript travel as marked strings, and are written back as numbers. */
const MARK = '\u0000n:';
const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;
const isLong = (n: string) => n.split(/[eE]/)[0].replace(/^-|\./g, '').replace(/^0+/, '').length > 15;

const parse = (text: string): unknown => JSON.parse(text.replace(/("(?:\\.|[^"\\])*")|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
  (match, string) => (string || !isLong(match) ? match : `"\\u0000n:${match}"`)));
const stringify = (v: unknown, indent?: string) => JSON.stringify(v, null, indent).replace(/"\\u0000n:([^"]+)"/g, '$1');

type Row = Record<string, unknown>;
const isRecords = (v: unknown): v is Row[] => Array.isArray(v) && v.every((r) => r && typeof r === 'object' && !Array.isArray(r));
const kindOf = (v: unknown) => (typeof v === 'string' && v.startsWith(MARK) ? 'number' : v === null || v === undefined ? 'none' : typeof v);
const text = (v: unknown): Cell => (v === null || v === undefined ? null
  : typeof v === 'object' ? stringify(v) : String(v).startsWith(MARK) ? String(v).slice(MARK.length) : String(v));

/** Turns edited text back into the kind of value the cell, or else the column, already holds. */
function typed(value: string, previous: unknown, kinds: Set<string>): unknown {
  const kind = kindOf(previous) !== 'none' ? kindOf(previous) : kinds.size === 1 ? [...kinds][0] : 'string';
  if (kind === 'number' && NUMBER.test(value)) return isLong(value) ? MARK + value : Number(value);
  if (kind === 'boolean' && (value === 'true' || value === 'false')) return value === 'true';
  if (kind === 'object') {
    try { const v = parse(value); if (v && typeof v === 'object') return v; } catch { /* kept as text */ }
  }
  return value;
}

/** A JSON document holds one array of objects, or an object with several. */
export function jsonDocument(bytes: Buffer, name: string): FileDocument {
  const source = bytes.toString('utf8');
  let data: unknown;
  try { data = parse(source.replace(/^\uFEFF/, '')); }
  catch (e: any) { throw new BeehiveError('INVALID_FILE', `Not valid JSON: ${e.message}`); }
  const found: [string | null, Row[]][] = isRecords(data) ? [[null, data]]
    : data && typeof data === 'object' && !Array.isArray(data) ? Object.entries(data).filter((e): e is [string, Row[]] => isRecords(e[1])) : [];
  const parts = found.filter(([, rows]) => rows.length).map(([key, records]) => ({ key, records, columns: [...new Set(records.flatMap((r) => Object.keys(r)))] }));
  if (!parts.length) throw new BeehiveError('INVALID_FILE', 'Expected an array of objects, or an object whose values are arrays of objects');

  return {
    tables: parts.map((p) => ({
      name: p.key ?? name, columns: p.columns,
      rows: p.records.map((r) => p.columns.map((c) => text(Object.hasOwn(r, c) ? r[c] : null))),
    })),
    write(changes) {
      let root = data;
      for (const change of changes) {
        const { key, records, columns } = parts[change.table];
        const kinds = columns.map((c) => new Set(records.map((r) => kindOf(r[c])).filter((k) => k !== 'none')));
        const apply = (record: Row, column: number, value: Cell) => {
          const field = columns[column];
          if (value !== null) record[field] = typed(value, record[field], kinds[column]);
          else if (Object.hasOwn(record, field)) record[field] = null;
        };
        const next = records.flatMap((record, i) => {
          if (change.deleted.has(i)) return [];
          const updates = change.updated.get(i);
          if (!updates) return [record];
          const copy = { ...record };
          for (const [column, value] of updates) apply(copy, column, value);
          return [copy];
        });
        for (const row of change.inserted) {
          const record: Row = {};
          row.forEach((value, column) => apply(record, column, value));
          if (!Object.keys(record).length) throw new BeehiveError('INVALID_INPUT', 'A new row needs at least one value');
          next.push(record);
        }
        if (!next.length) throw new BeehiveError('UNSUPPORTED', 'A JSON table keeps its columns in its rows, so its last row cannot be deleted');
        if (key === null) root = next;
        else root = { ...(root as Row), [key]: next };
      }
      // Keep the file's own layout: indentation, line endings, BOM and final newline.
      const indent = /\n([ \t]+)/.exec(source)?.[1];
      let out = stringify(root, indent);
      if (source.includes('\r\n')) out = out.replace(/\n/g, '\r\n');
      if (/\n$/.test(source)) out += source.endsWith('\r\n') ? '\r\n' : '\n';
      return Buffer.from((source.startsWith('\uFEFF') ? '\uFEFF' : '') + out, 'utf8');
    },
  };
}
