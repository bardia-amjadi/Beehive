import type { Cell } from '../../contracts/src/index';
import { BeehiveError } from '../../database-core/src/index';
import type { FileDocument } from './document';

interface Record_ { cells: string[]; raw: string; }

/** The delimiter that splits the first lines into the same number of fields most consistently. */
function detect(sample: string, name: string): string {
  if (/\.tsv$/i.test(name)) return '\t';
  // Count each delimiter per line, ignoring those inside quotes. The most consistent non-zero count wins.
  const lines: string[] = [];
  let line = '', quoted = false;
  for (const c of sample) {
    if (c === '"') quoted = !quoted;
    if (!quoted && (c === '\n' || c === '\r')) { if (line) lines.push(line); line = ''; if (lines.length >= 10) break; continue; }
    line += c;
  }
  if (line && lines.length < 10) lines.push(line);
  const count = (l: string, d: string) => { let n = 0, q = false; for (const c of l) { if (c === '"') q = !q; else if (c === d && !q) n++; } return n; };
  let best = ',', score = 0;
  for (const d of [',', ';', '\t', '|']) {
    const counts = lines.map((l) => count(l, d));
    const s = counts.length && counts[0] > 0 && counts.every((c) => c === counts[0]) ? counts[0] : 0;
    if (s > score) { best = d; score = s; }
  }
  return best;
}

/** RFC 4180 parsing that remembers each record's exact source text, so untouched rows are written back unchanged. */
function parse(text: string, delimiter: string): { records: Record_[]; eol: string } {
  const records: Record_[] = [];
  let cells: string[] = [], field = '', quoted = false, start = 0, i = 0, eol = '';
  const endRecord = (end: number, next: number) => {
    cells.push(field);
    if (!(cells.length === 1 && cells[0] === '' && end === start)) records.push({ cells, raw: text.slice(start, end) });
    cells = []; field = ''; start = next;
  };
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { quoted = true; i++; continue; }
    if (c === delimiter) { cells.push(field); field = ''; i++; continue; }
    if (c === '\n' || c === '\r') {
      const width = c === '\r' && text[i + 1] === '\n' ? 2 : 1;
      eol ||= text.slice(i, i + width);
      endRecord(i, i + width); i += width; continue;
    }
    field += c; i++;
  }
  if (quoted) throw new BeehiveError('INVALID_FILE', 'Not a valid CSV file: a quoted value is never closed');
  if (start < text.length) endRecord(text.length, text.length);
  return { records, eol: eol || '\r\n' };
}

const encode = (cells: string[], delimiter: string) => cells.map((v) =>
  (v.includes(delimiter) || /["\r\n]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replaceAll('"', '""')}"` : v)).join(delimiter);

/** A delimited text file: the first line names the columns, every value is text. */
export function csvDocument(bytes: Buffer, name: string, fileName = name): FileDocument {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const text = bytes.toString('utf8', bom ? 3 : 0);
  const delimiter = detect(text.slice(0, 20000), fileName);
  const { records, eol } = parse(text, delimiter);
  if (!records.length) throw new BeehiveError('INVALID_FILE', 'The file is empty');
  const [header, ...body] = records;
  const width = header.cells.length;
  const long = body.findIndex((r) => r.cells.length > width);
  if (long >= 0) throw new BeehiveError('INVALID_FILE', `Line ${long + 2} has more values than the ${width} column names on line 1`);
  const seen = new Map<string, number>();
  const columns = header.cells.map((c, i) => {
    const base = c.trim() || `column ${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });
  const pad = (cells: string[]) => Array.from({ length: width }, (_, i) => cells[i] ?? '');

  return {
    tables: [{ name, columns, rows: body.map((r) => pad(r.cells)) }],
    write(changes) {
      const change = changes[0];
      const out: string[] = [header.raw];
      body.forEach((record, i) => {
        if (change.deleted.has(i)) return;
        const updates = change.updated.get(i);
        if (!updates) { out.push(record.raw); return; }
        const cells = pad(record.cells);
        for (const [column, value] of updates) cells[column] = value ?? '';
        out.push(encode(cells, delimiter));
      });
      for (const row of change.inserted) {
        if (row.every((v: Cell) => v === null || v === '')) throw new BeehiveError('INVALID_INPUT', 'A new row needs at least one value');
        out.push(encode(row.map((v: Cell) => v ?? ''), delimiter));
      }
      const final = /[\r\n]$/.test(text) ? eol : '';
      return Buffer.from((bom ? '﻿' : '') + out.join(eol) + final, 'utf8');
    },
  };
}
