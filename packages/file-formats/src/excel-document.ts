/** Edits are patched into the sheet XML, so styles, other sheets and untouched formulas stay as they were. */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { Cell } from '../../contracts/src/index';
import { BeehiveError } from '../../database-core/src/index';
import type { FileDocument, FileTable, TableChange } from './document';
import { readWorkbook } from './readers';

const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;
const DATE = /^\d{4}-\d\d-\d\d( \d\d:\d\d:\d\d)?$/;
const unsupported = (message: string) => new BeehiveError('UNSUPPORTED', `${message} Nothing was saved.`);
const xml = (v: string) => v
  .replace(/[^\t\n\r -\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r/g, '&#13;');
const letters = (i: number): string => (i >= 26 ? letters(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
const attr = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1];
const column = (ref: string) => [...ref.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

interface XmlRow { r: number; attrs: string; cells: Map<number, string>; }

function parseRows(data: string): XmlRow[] {
  let r = 0;
  return [...data.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)].map(([, attrs, body = '']) => {
    r = Number(attr(attrs, 'r') ?? r + 1);
    let next = 0;
    const cells = new Map<number, string>();
    for (const [cell, cellAttrs] of body.matchAll(/<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g)) {
      const ref = attr(cellAttrs, 'r');
      const index = ref ? column(ref) : next;
      next = index + 1;
      cells.set(index, cell);
    }
    // "spans" is only a hint and would go stale.
    return { r, attrs: attrs.replace(/\s(r|spans)="[^"]*"/g, ''), cells };
  });
}

/** Rewrites the reference of one cell, for new and shifted rows. */
const at = (cell: string, ref: string) => `<c r="${ref}"${cell.slice(2).replace(/^([^>]*?)\sr="[^"]*"/, '$1')}`;

function build(value: Cell, ref: string, old: string | undefined, template: string | undefined, numericColumn: boolean, dateStyle: boolean[]) {
  const source = old ?? template ?? '';
  const open = /^<c\b([^>]*?)\/?>/.exec(source)?.[1] ?? '';
  const style = attr(open, 's');
  const head = `<c r="${ref}"${style ? ` s="${style}"` : ''}`;
  if (value === null) return `${head}/>`;
  const type = attr(open, 't');
  const wasText = type === 's' || type === 'inlineStr' || type === 'str';
  if (type === 'b' && (value === 'true' || value === 'false')) return `${head} t="b"><v>${value === 'true' ? 1 : 0}</v></c>`;
  if (dateStyle[Number(style ?? 0)] && DATE.test(value)) {
    const serial = Date.parse(`${value.replace(' ', 'T')}${value.length > 10 ? '' : 'T00:00:00'}Z`) / 86400000 + 25569;
    if (Number.isFinite(serial)) return `${head}><v>${serial}</v></c>`;
  }
  const hadValue = /<v>/.test(source);
  const numeric = !wasText && type !== 'b' && (hadValue || numericColumn);
  if (numeric && NUMBER.test(value) && value.replace(/^-|\./g, '').length <= 15) return `${head}><v>${value}</v></c>`;
  return `${head} t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
}

export function excelDocument(bytes: Buffer): FileDocument {
  const book = readWorkbook(bytes);
  const sheets: { file: string; rowNumbers: number[] }[] = [];
  const tables: FileTable[] = [];
  for (const { name, file } of book.sheets) {
    const [head, ...rest] = [...book.rows(file)];
    if (!head) continue; // empty sheets have nothing to show
    const columns = Array.from(head.cells, (v, i) => v ?? `column ${i + 1}`);
    tables.push({ name, columns, rows: rest.map((row) => columns.map((_, i) => row.cells[i] ?? null)) });
    sheets.push({ file, rowNumbers: rest.map((row) => row.r) });
  }
  if (!tables.length) throw new BeehiveError('INVALID_FILE', 'The workbook has no data');

  function patch(parts: Record<string, Uint8Array>, change: TableChange) {
    const { file, rowNumbers } = sheets[change.table];
    const table = tables[change.table];
    let sheet = strFromU8(parts[file]);
    const match = /<sheetData\s*\/>|<sheetData>([\s\S]*)<\/sheetData>/.exec(sheet);
    if (!match) throw unsupported(`Sheet "${table.name}" uses a layout Beehive cannot edit.`);
    let rows = parseRows(match[1] ?? '');
    const byNumber = new Map(rows.map((row) => [row.r, row]));
    const numeric = table.columns.map((_, i) => {
      const values = table.rows.map((r) => r[i]).filter((v): v is string => v !== null);
      return !!values.length && values.every((v) => NUMBER.test(v));
    });
    const template = byNumber.get(rowNumbers.at(-1) ?? -1);

    for (const [index, updates] of change.updated) {
      const row = byNumber.get(rowNumbers[index])!;
      for (const [c, value] of updates) {
        const old = row.cells.get(c);
        if (old && /<f\b[^>]*(t="array"|\sref=")/.test(old)) throw unsupported(`${letters(c)}${row.r} holds a formula that other cells share.`);
        row.cells.set(c, build(value, `${letters(c)}${row.r}`, old, template?.cells.get(c), numeric[c], book.dateStyle));
      }
    }

    let last = rowNumbers.at(-1) ?? rows.find((row) => row.cells.size)?.r ?? 0;
    for (const values of change.inserted) {
      if (values.every((v) => v === null)) throw new BeehiveError('INVALID_INPUT', 'A new row needs at least one value');
      const r = ++last;
      let row = byNumber.get(r);
      if (!row) { row = { r, attrs: template?.attrs ?? '', cells: new Map() }; rows.push(row); byNumber.set(r, row); }
      values.forEach((value, c) => {
        const like = row!.cells.get(c) ?? template?.cells.get(c);
        // A copied style must not bring the template's value or type with it.
        const style = like && /^<c\b[^>]*?\ss="(\d+)"/.exec(like)?.[1];
        const wasText = like && /^<c\b[^>]*\st="(s|inlineStr|str)"/.test(like);
        const blank = like ? `<c${style ? ` s="${style}"` : ''}${wasText ? ' t="inlineStr"' : ''}/>` : undefined;
        if (value !== null || blank) row!.cells.set(c, build(value, `${letters(c)}${r}`, undefined, blank, numeric[c], book.dateStyle));
      });
    }

    if (change.deleted.size) {
      // Moving rows up would break anything that points at them by address.
      const formulas = Object.entries(parts).some(([n, data]) => /^xl\/worksheets\/[^/]+\.xml$/.test(n) && /<f[\s>/]/.test(strFromU8(data)));
      if (formulas || /<(mergeCell|tablePart|hyperlink|legacyDrawing|drawing)\b/.test(sheet) || /<definedName\b/.test(strFromU8(parts['xl/workbook.xml']))) {
        throw unsupported('This workbook has formulas, merged cells, tables, links, comments or named ranges, so deleting rows could break it. Clear the cells instead, or delete the rows in Excel.');
      }
      const gone = [...change.deleted].map((i) => rowNumbers[i]).sort((a, b) => a - b);
      rows = rows.filter((row) => !gone.includes(row.r)).map((row) => {
        const r = row.r - gone.filter((n) => n < row.r).length;
        return r === row.r ? row : { ...row, r, cells: new Map([...row.cells].map(([c, cell]) => [c, at(cell, `${letters(c)}${r}`)])) };
      });
    }

    rows.sort((a, b) => a.r - b.r);
    const body = rows.map((row) => `<row r="${row.r}"${row.attrs}>${[...row.cells].sort((a, b) => a[0] - b[0]).map((c) => c[1]).join('')}</row>`).join('');
    sheet = `${sheet.slice(0, match.index)}<sheetData>${body}</sheetData>${sheet.slice(match.index + match[0].length)}`;
    parts[file] = strToU8(sheet.replace(/<dimension\b[^>]*\/>/, ''));
  }

  return {
    tables,
    write(changes) {
      const parts = unzipSync(bytes);
      for (const change of changes) patch(parts, change);
      // Ask Excel to recalculate, since formulas may depend on what changed.
      if (parts['xl/calcChain.xml']) {
        delete parts['xl/calcChain.xml'];
        for (const name of ['[Content_Types].xml', 'xl/_rels/workbook.xml.rels']) {
          if (parts[name]) parts[name] = strToU8(strFromU8(parts[name]).replace(/<(Override|Relationship)\b[^>]*calcChain[^>]*\/>/g, ''));
        }
      }
      const workbook = strFromU8(parts['xl/workbook.xml']);
      parts['xl/workbook.xml'] = strToU8(/<calcPr\b/.test(workbook)
        ? workbook.replace(/<calcPr\b([^>]*?)(\/?)>/, (_, a: string, end: string) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${end}>`)
        : workbook.replace(/<\/(sheets|definedNames)>(?![\s\S]*<\/definedNames>)/, '$&<calcPr fullCalcOnLoad="1"/>'));
      return zipSync(parts);
    },
  };
}
