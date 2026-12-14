/** Import file readers. Every reader yields rows of text values, with null for "no value". */
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { unzipSync, strFromU8 } from 'fflate';
import type { Cell, ImportOptions } from '../../contracts/src/index';
import { BeehiveError } from '../../database-core/src/index';

export interface Source {
  columns: string[];
  sheets: string[];
  rows(): AsyncGenerator<Cell[]>;
}

const JSON_LIMIT = 100 * 1024 * 1024;
const XLSX_LIMIT = 50 * 1024 * 1024;
const XLSX_EXPANDED_LIMIT = 300 * 1024 * 1024;

const bad = (message: string) => new BeehiveError('INVALID_FILE', message);

async function* csvRows(path: string, delimiter: string): AsyncGenerator<Cell[]> {
  const decoder = new StringDecoder('utf8');
  let row: Cell[] = [], field = '', quoted = false, inQuotes = false, quote = false, first = true;
  const end = () => { row.push(field === '' && !quoted ? null : field); field = ''; quoted = false; };

  function* feed(text: string) {
    for (const ch of text) {
      if (first) { first = false; if (ch === '﻿') continue; }
      if (inQuotes) {
        if (quote) {
          quote = false;
          if (ch === '"') { field += '"'; continue; }
          inQuotes = false; // the previous quote closed the field
        } else if (ch === '"') { quote = true; continue; }
        else { field += ch; if (field.length > 16e6) throw bad('A field is larger than 16 MB. Check for an unclosed quote.'); continue; }
      }
      if (ch === delimiter) end();
      else if (ch === '\n') {
        if (field.endsWith('\r') && !quoted) field = field.slice(0, -1);
        end();
        // Skip blank lines.
        if (row.length > 1 || row[0] !== null) yield row;
        row = [];
      } else if (ch === '"' && field === '' && !quoted) { inQuotes = true; quoted = true; }
      else if (ch !== '\r' || !quoted) field += ch;
    }
  }

  for await (const chunk of createReadStream(path)) yield* feed(decoder.write(chunk as Buffer));
  yield* feed(decoder.end());
  if (inQuotes && !quote) throw bad('The file ends inside a quoted field');
  if (field !== '' || quoted || row.length) { end(); yield row; }
}

async function csv(path: string, { delimiter = ',', header = true }: ImportOptions): Promise<Source> {
  let head: Cell[] | undefined;
  for await (const row of csvRows(path, delimiter)) { head = row; break; }
  if (!head) throw bad('The file is empty');
  const columns = head.map((v, i) => (header ? v ?? `column ${i + 1}` : `column ${i + 1}`));
  return {
    columns, sheets: [],
    async *rows() {
      let skip = header;
      for await (const row of csvRows(path, delimiter)) {
        if (skip) { skip = false; continue; }
        if (row.length !== columns.length) throw bad(`A row has ${row.length} fields, but the header has ${columns.length}`);
        yield row;
      }
    },
  };
}

async function sized(path: string, limit: number, kind: string) {
  const { size } = await stat(path);
  if (size > limit) throw new BeehiveError('TOO_LARGE', `${kind} files over ${limit / 1024 / 1024} MB are not supported. Use CSV for large imports.`);
}

/** JSON.parse rounds long numbers, so those are kept as text before parsing. */
export function parseExact(text: string): unknown {
  return JSON.parse(text.replace(/("(?:\\.|[^"\\])*")|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (match, string) => {
    if (string) return string;
    const digits = match.split(/[eE]/)[0].replace(/^-|\./g, '').replace(/^0+/, '');
    return digits.length > 15 ? `"${match}"` : match;
  }));
}

async function readJson(path: string): Promise<unknown> {
  await sized(path, JSON_LIMIT, 'JSON');
  try { return parseExact((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')); }
  catch (e: any) { throw bad(`Not valid JSON: ${e.message}`); }
}

const isRecords = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every((r) => r && typeof r === 'object' && !Array.isArray(r));

function records(data: Record<string, unknown>[]) {
  const columns = [...new Set(data.flatMap((r) => Object.keys(r)))];
  const text = (v: unknown): Cell => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return { columns, rows: data.map((r) => columns.map((c) => text(Object.hasOwn(r, c) ? r[c] : null))) };
}

async function json(path: string): Promise<Source> {
  const data = await readJson(path);
  if (!isRecords(data)) throw bad('Expected a JSON array of objects');
  if (!data.length) throw bad('The array is empty');
  const table = records(data);
  return { columns: table.columns, sheets: [], async *rows() { yield* table.rows; } };
}

const unxml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, e: string) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()];
});
const attr = (tag: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1];
const textOf = (s: string) => unxml([...s.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));

/** Excel stores dates as day numbers; only the cell style says they are dates. */
function excelDate(serial: number) {
  const iso = new Date(Math.round((serial - 25569) * 86400) * 1000).toISOString();
  return serial % 1 === 0 ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

export interface SheetRow { r: number; cells: Cell[]; }
export interface Workbook {
  sheets: { name: string; file: string }[];
  /** Which cell styles show a number as a date. */
  dateStyle: boolean[];
  rows(file: string): Generator<SheetRow>;
}

export function readWorkbook(bytes: Uint8Array): Workbook {
  let expanded = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(f.name)) return false;
        expanded += f.originalSize;
        if (expanded > XLSX_EXPANDED_LIMIT) throw bad('The workbook is too large when unpacked');
        return true;
      },
    });
  } catch (e: any) { throw e instanceof BeehiveError ? e : bad('Not a readable .xlsx file'); }
  const part = (name: string) => (files[name] ? strFromU8(files[name]) : '');
  const targets = new Map([...part('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*>/g)]
    .map(([tag]) => [attr(tag, 'Id'), attr(tag, 'Target')!.replace(/^\/?(xl\/)?/, 'xl/')]));
  const sheets = [...part('xl/workbook.xml').matchAll(/<sheet\s[^>]*>/g)]
    .map(([tag]) => ({ name: unxml(attr(tag, 'name') ?? ''), file: targets.get(attr(tag, 'r:id'))! }));
  if (!sheets.length) throw bad('The workbook has no sheets');

  const shared = [...part('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1].replace(/<rPh[\s\S]*?<\/rPh>/g, '')));
  const styles = part('xl/styles.xml');
  const custom = new Set([...styles.matchAll(/<numFmt\s[^>]*>/g)]
    .filter(([tag]) => /[ymdhs]/i.test(unxml(attr(tag, 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')))
    .map(([tag]) => Number(attr(tag, 'numFmtId'))));
  const dateStyle = [...(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '').matchAll(/<xf\s[^>]*>/g)].map(([tag]) => {
    const id = Number(attr(tag, 'numFmtId'));
    return (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || custom.has(id);
  });

  function* rows(file: string) {
    let number = 0;
    for (const [, rowAttrs, body = ''] of part(file).matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      number = Number(attr(rowAttrs, 'r') ?? number + 1);
      const row: Cell[] = [];
      let next = 0;
      for (const [, attrs, inner] of body.matchAll(/<c((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(attrs, 'r');
        const index = ref ? [...ref.replace(/\d+$/, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : next;
        if (index > 16383) throw bad('Invalid cell reference');
        next = index + 1;
        const type = attr(attrs, 't');
        const raw = /<v>([\s\S]*?)<\/v>/.exec(inner ?? '')?.[1];
        let value: Cell = null;
        if (type === 'inlineStr') value = textOf(inner ?? '');
        else if (raw !== undefined) {
          if (type === 's') value = shared[Number(raw)] ?? null;
          else if (type === 'str' || type === 'e') value = unxml(raw);
          else if (type === 'b') value = raw === '1' ? 'true' : 'false';
          else value = dateStyle[Number(attr(attrs, 's') ?? 0)] ? excelDate(Number(raw)) : raw;
        }
        while (row.length < index) row.push(null);
        row[index] = value;
      }
      if (row.some((v) => v !== null)) yield { r: number, cells: row };
    }
  }
  return { sheets, dateStyle, rows };
}

async function xlsx(path: string, { sheet, header = true }: ImportOptions): Promise<Source> {
  await sized(path, XLSX_LIMIT, 'Excel');
  const book = readWorkbook(await readFile(path));
  const { sheets } = book;
  const chosen = sheets.find((s) => s.name === sheet) ?? sheets[0];
  const head = (book.rows(chosen.file).next().value as SheetRow | undefined)?.cells;
  if (!head) throw Object.assign(bad(`Sheet "${chosen.name}" is empty`), { sheets: sheets.map((s) => s.name) });
  const columns = Array.from(head, (v, i) => (header ? v ?? `column ${i + 1}` : `column ${i + 1}`));
  return {
    columns, sheets: sheets.map((s) => s.name),
    async *rows() {
      let skip = header;
      for (const { cells } of book.rows(chosen.file)) {
        if (skip) { skip = false; continue; }
        yield columns.map((_, i) => cells[i] ?? null);
      }
    },
  };
}

export function openSource(path: string, options: ImportOptions): Promise<Source> {
  const ext = path.toLowerCase().split('.').pop();
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') return csv(path, { delimiter: ext === 'tsv' ? '\t' : ',', ...options });
  if (ext === 'json') return json(path);
  if (ext === 'xlsx') return xlsx(path, options);
  return Promise.reject(bad('Choose a .csv, .tsv, .txt, .json or .xlsx file'));
}
