import { parquetMetadata, parquetReadObjects, type SchemaElement } from 'hyparquet';
import { parquetWriteBuffer, type ColumnSource } from 'hyparquet-writer';
import type { Cell } from '../../contracts/src/index';
import { BeehiveError } from '../../database-core/src/index';
import type { FileDocument } from './document';

/** Column types that can be written back exactly. Anything else makes the file read-only. */
const WRITABLE = new Set(['BOOLEAN', 'INT32', 'INT64', 'FLOAT', 'DOUBLE']);
const isString = (e: SchemaElement) => e.type === 'BYTE_ARRAY' && (e.converted_type === 'UTF8' || !!e.logical_type && 'type' in e.logical_type && e.logical_type.type === 'STRING');
const plain = (e: SchemaElement) => e.logical_type === undefined && (e.converted_type === undefined);

const show = (v: unknown): Cell => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)) : String(v));

/** Reads one Parquet file as a single table and writes it back as a whole when it is edited. */
export async function parquetDocument(bytes: Buffer, name: string): Promise<FileDocument> {
  const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let schema: SchemaElement[];
  try { schema = parquetMetadata(file).schema; }
  catch (e: any) { throw new BeehiveError('INVALID_FILE', `Not a valid Parquet file: ${e.message}`); }
  const leaves = schema.slice(1);
  if (!leaves.length) throw new BeehiveError('INVALID_FILE', 'The file has no columns');
  const flat = schema[0].num_children === leaves.length && leaves.every((e) => !e.num_children && e.repetition_type !== 'REPEATED');
  const rows = await parquetReadObjects({ file, utf8: true }) as Record<string, unknown>[];
  const columns = leaves.map((e) => e.name);
  const kinds = leaves.map((e) => (isString(e) ? 'STRING' : plain(e) && e.type && WRITABLE.has(e.type) ? e.type : undefined));
  const blocker = !flat ? 'it has nested or repeated columns'
    : leaves.find((_, i) => !kinds[i]) ? `column "${leaves.find((_, i) => !kinds[i])!.name}" has a type Beehive cannot write back exactly` : '';

  return {
    tables: [{ name, columns, rows: rows.map((r) => columns.map((c) => show(r[c]))) }],
    write(changes) {
      if (blocker) throw new BeehiveError('UNSUPPORTED', `This Parquet file is read-only here: ${blocker}.`);
      const change = changes[0];
      const parse = (text: string, i: number): unknown => {
        const kind = kinds[i], label = `"${columns[i]}"`;
        const bad = (what: string) => new BeehiveError('INVALID_INPUT', `${label} needs ${what}`);
        if (kind === 'STRING') return text;
        if (kind === 'BOOLEAN') { if (text !== 'true' && text !== 'false') throw bad('true or false'); return text === 'true'; }
        if (kind === 'INT64' || kind === 'INT32') {
          if (!/^-?\d+$/.test(text)) throw bad('a whole number');
          const n = BigInt(text), limit = kind === 'INT32' ? 2n ** 31n : 2n ** 63n;
          if (n >= limit || n < -limit) throw bad('a number in range');
          return kind === 'INT32' ? Number(n) : n;
        }
        const n = Number(text);
        if (text.trim() === '' || Number.isNaN(n)) throw bad('a number');
        return n;
      };
      const next: unknown[][] = [];
      const cell = (v: Cell, i: number, old?: unknown) => {
        if (v === null) {
          if (leaves[i].repetition_type === 'REQUIRED') throw new BeehiveError('INVALID_INPUT', `"${columns[i]}" cannot be empty`);
          return null;
        }
        return old !== undefined && show(old) === v ? old : parse(v, i);
      };
      rows.forEach((row, r) => {
        if (change.deleted.has(r)) return;
        const edits = change.updated.get(r);
        next.push(columns.map((c, i) => (edits?.has(i) ? cell(edits.get(i)!, i, row[c]) : row[c] ?? null)));
      });
      for (const row of change.inserted) next.push(columns.map((_, i) => cell(row[i] ?? null, i)));
      const columnData: ColumnSource[] = columns.map((c, i) => {
        const values = next.map((r) => r[i]);
        const nullable = leaves[i].repetition_type !== 'REQUIRED';
        const type = kinds[i] as 'INT32' | 'INT64' | 'STRING';
        const data = type === 'INT64' ? (nullable ? values.map((v) => (v === null ? null : BigInt(v as bigint))) : BigInt64Array.from(values as bigint[]))
          : values;
        return { name: c, data: data as ColumnSource['data'], type, nullable };
      });
      return new Uint8Array(parquetWriteBuffer({ columnData }));
    },
  };
}
