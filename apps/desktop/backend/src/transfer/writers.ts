/** Streaming writers: rows are written as they arrive, so memory use does not grow with the table. */
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { Zip, ZipDeflate, strToU8 } from 'fflate';
import { family, type Cell, type ColumnInfo, type ExportFormat, type ProviderId } from '../../../../../packages/contracts/src/index';
import { BeehiveError } from '../../../../../packages/database-core/src/index';

export interface Writer {
  write(rows: Cell[][]): Promise<void>;
  /** Moves the finished file into place. */
  finish(): Promise<void>;
  abort(): Promise<void>;
}

export interface WriterOptions {
  path: string;
  format: ExportFormat;
  columns: ColumnInfo[];
  /** Needed for SQL output. */
  sql?: { provider: ProviderId; schema: string; table: string };
}

const NUMERIC = /int|serial|numeric|decimal|real|double|float/i;
const NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const BINARY = /blob|binary|bytea/i;

function csvField(v: Cell) {
  if (v === null) return '';
  // An empty string is quoted so that it stays distinct from NULL.
  return v === '' || /[",\r\n]|^\s|\s$/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

const xml = (v: string) => v
  .replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, '�')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r/g, '&#13;');

function uniqueNames(columns: ColumnInfo[]) {
  const seen = new Set<string>();
  return columns.map(({ name }) => {
    let next = name;
    for (let i = 2; seen.has(next); i++) next = `${name}_${i}`;
    seen.add(next);
    return next;
  });
}

function sqlLiterals({ provider, schema, table }: NonNullable<WriterOptions['sql']>, columns: ColumnInfo[]) {
  const mysql = family(provider) === 'mysql';
  const q = (n: string) => (mysql ? `\`${n.replaceAll('`', '``')}\`` : `"${n.replaceAll('"', '""')}"`);
  const literal = (v: Cell, c: ColumnInfo) => {
    if (v === null) return 'NULL';
    if (NUMERIC.test(c.type) && NUMBER.test(v)) return v;
    if (family(provider) !== 'postgresql' && BINARY.test(c.type) && /^\\x[0-9a-f]*$/i.test(v)) return provider === 'sqlserver' ? `0x${v.slice(2)}` : `X'${v.slice(2)}'`;
    return `${provider === 'sqlserver' ? 'N' : ''}'${(mysql ? v.replaceAll('\\', '\\\\') : v).replaceAll("'", "''")}'`;
  };
  const head = `INSERT INTO ${q(schema)}.${q(table)} (${columns.map((c) => q(c.name)).join(', ')}) VALUES\n`;
  return (rows: Cell[][]) => head + rows.map((r) => `  (${r.map((v, i) => literal(v, columns[i])).join(', ')})`).join(',\n') + ';\n';
}

const columnLetters = (i: number): string => (i >= 26 ? columnLetters(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

const XLSX_PARTS: Record<string, string> = {
  '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
  '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
};

export async function createWriter({ path, format, columns, sql }: WriterOptions): Promise<Writer> {
  if (!path.toLowerCase().endsWith(`.${format}`)) throw new BeehiveError('INVALID_INPUT', `The file name must end with .${format}`);
  if (format === 'sql' && !sql) throw new BeehiveError('INVALID_INPUT', 'SQL export is available for tables only');
  const partial = `${path}.partial`;
  const out = createWriteStream(partial);
  await once(out, 'open');
  let failed: Error | undefined;
  out.on('error', (e) => { failed = e; });
  const put = async (chunk: string | Uint8Array) => {
    if (failed) throw failed;
    if (!out.write(chunk)) await once(out, 'drain');
  };

  let zip: Zip | undefined;
  let sheet: ZipDeflate | undefined;
  let pending: Uint8Array[] = [];
  const flush = async () => { const chunks = pending; pending = []; for (const c of chunks) await put(c); };
  const names = uniqueNames(columns);
  const insert = format === 'sql' ? sqlLiterals(sql!, columns) : undefined;
  let count = 0;

  const xlsxRow = (values: Cell[], header: boolean) => {
    const n = ++count;
    if (n > 1048576) throw new BeehiveError('TOO_LARGE', 'Excel sheets hold at most 1,048,575 data rows. Export to CSV instead.');
    const cells = values.map((v, i) => {
      if (v === null) return '';
      if (v.length > 32767) throw new BeehiveError('TOO_LARGE', `A value in "${names[i]}" is longer than Excel allows. Export to CSV or JSON instead.`);
      const ref = `${columnLetters(i)}${n}`;
      // Numbers Excel cannot hold exactly stay text.
      if (!header && NUMERIC.test(columns[i].type) && NUMBER.test(v) && v.replace(/^-|\./g, '').length <= 15) return `<c r="${ref}"><v>${v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    });
    return `<row r="${n}">${cells.join('')}</row>`;
  };

  if (format === 'csv') await put('﻿' + names.map(csvField).join(',') + '\r\n');
  if (format === 'json') await put('[');
  if (format === 'xml') await put('<?xml version="1.0" encoding="UTF-8"?>\n<rows>\n');
  if (format === 'xlsx') {
    zip = new Zip((error, chunk) => { if (error) failed = error; else pending.push(chunk); });
    for (const [name, content] of Object.entries(XLSX_PARTS)) {
      const part = new ZipDeflate(name);
      zip.add(part);
      part.push(strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + content), true);
    }
    sheet = new ZipDeflate('xl/worksheets/sheet1.xml');
    zip.add(sheet);
    sheet.push(strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + xlsxRow(names, true)));
    await flush();
  }

  return {
    async write(rows) {
      if (!rows.length) return;
      if (format === 'csv') await put(rows.map((r) => r.map(csvField).join(',') + '\r\n').join(''));
      else if (format === 'json') {
        const text = rows.map((r) => `\n  ${JSON.stringify(Object.fromEntries(r.map((v, i) => [names[i], v])))}`).join(',');
        await put((count ? ',' : '') + text);
        count += rows.length;
      } else if (format === 'xml') {
        await put(rows.map((r) => `  <row>${r.map((v, i) => (v === null
          ? `<field name="${xml(names[i])}" null="true"/>` : `<field name="${xml(names[i])}">${xml(v)}</field>`)).join('')}</row>\n`).join(''));
      } else if (format === 'sql') {
        for (let i = 0; i < rows.length; i += 100) await put(insert!(rows.slice(i, i + 100)));
      } else {
        sheet!.push(strToU8(rows.map((r) => xlsxRow(r, false)).join('')));
        await flush();
      }
    },
    async finish() {
      if (format === 'json') await put(count ? '\n]\n' : ']\n');
      if (format === 'xml') await put('</rows>\n');
      if (format === 'xlsx') {
        sheet!.push(strToU8('</sheetData></worksheet>'), true);
        zip!.end();
        await flush();
      }
      out.end();
      await once(out, 'close');
      if (failed) throw failed;
      await rename(partial, path);
    },
    async abort() {
      out.destroy();
      await rm(partial, { force: true });
    },
  };
}
