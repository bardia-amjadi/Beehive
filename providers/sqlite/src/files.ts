/** JSON and Excel files are loaded into an in-memory SQLite database, so they can be browsed,
 *  queried and edited with SQL. Committed changes are written back to the file. */
import { createHash } from 'node:crypto';
import { copyFile, readFile, rename, rm, stat, writeFile, constants } from 'node:fs/promises';
import path from 'node:path';
import type { Cell, ExecuteResult } from '../../../packages/contracts/src/index';
import { BeehiveError, serial, type Session } from '../../../packages/database-core/src/index';
import type { FileDocument, TableChange } from '../../../packages/file-formats/src/document';
import { openSession } from './index';

const INTEGER = /^-?(0|[1-9]\d{0,17})$/;
const REAL = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

/** Text stays text unless every value is plainly a number; leading zeros are never dropped. */
function typeOf(rows: Cell[][], i: number) {
  const values = rows.map((r) => r[i]).filter((v): v is string => v !== null);
  if (!values.length) return 'TEXT';
  if (values.every((v) => INTEGER.test(v))) return 'INTEGER';
  return values.every((v) => REAL.test(v) && v.replace(/^-|\./g, '').length <= 15) ? 'REAL' : 'TEXT';
}

/** SQLite names ignore case, so clashes get a number. */
function unique(names: string[]) {
  const seen = new Set<string>();
  return names.map((name) => {
    let next = name || 'column';
    for (let i = 2; seen.has(next.toLowerCase()); i++) next = `${name}_${i}`;
    seen.add(next.toLowerCase());
    return next;
  });
}

/** One row per id: the hidden row number followed by the cells. */
type Snapshot = Map<string, Cell[]>[];

function diff(before: Snapshot, after: Snapshot): TableChange[] {
  return before.flatMap((old, table) => {
    const change: TableChange = { table, updated: new Map(), deleted: new Set(), inserted: [] };
    for (const [id, cells] of old) {
      const next = after[table].get(id);
      if (!next) { change.deleted.add(Number(id) - 1); continue; }
      const changed = new Map(next.flatMap((v, i) => (v === cells[i] ? [] : [[i, v] as const])));
      if (changed.size) change.updated.set(Number(id) - 1, changed);
    }
    for (const [id, cells] of after[table]) if (!old.has(id)) change.inserted.push(cells);
    return change.updated.size || change.deleted.size || change.inserted.length ? [change] : [];
  });
}

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const stampOf = async (file: string) => { const s = await stat(file); return `${s.mtimeMs}:${s.size}`; };
const changedOutside = () => new BeehiveError('CONFLICT', 'The file changed outside Beehive. Refresh to load the new version, then make the change again. Nothing was saved.');

export async function openFile(file: string, limit: number, parse: (bytes: Buffer) => FileDocument | Promise<FileDocument>): Promise<Session> {
  const queue = serial();
  let document: FileDocument, names: string[] = [], before: Snapshot = [];
  let hash = '', stamp = '', inTransaction = false, version = 0, backedUp = false;
  /** The version of the data each table was last shown at. */
  const shown = new Map<string, number>();

  const open = () => openSession(async (send) => {
    const { size } = await stat(file);
    if (size > limit) throw new BeehiveError('TOO_LARGE', `Files over ${limit / 1024 / 1024} MB are not supported`);
    stamp = await stampOf(file);
    const bytes = await readFile(file);
    hash = digest(bytes);
    document = await parse(bytes);
    names = unique(document.tables.map((t) => (t.name.startsWith('sqlite_') ? `_${t.name}` : t.name)));
    await send('memory');
    for (const [n, t] of document.tables.entries()) {
      await send('addTable', names[n], unique(t.columns), t.columns.map((_, i) => typeOf(t.rows, i)));
      for (let i = 0; i < t.rows.length; i += 5000) await send('addRows', names[n], t.rows.slice(i, i + 5000));
    }
    await send('seal');
    before = await send('snapshot', names);
    inTransaction = false;
    version++;
  });
  let session = await open();

  const reload = async () => { await session.close(); session = await open(); };
  /** Picks up outside changes, but never throws away an open transaction. */
  const fresh = async () => { if (!inTransaction && (await stampOf(file)) !== stamp) await reload(); };

  async function save() {
    const changes = diff(before, await session.call('snapshot', names));
    if (!changes.length) return;
    if (digest(await readFile(file)) !== hash) throw changedOutside();
    const bytes = document.write(changes);
    const { dir, name, ext } = path.parse(file);
    const partial = `${file}.partial`;
    try {
      if (!backedUp) {
        const time = new Date().toISOString().replace(/\D/g, '').slice(0, 17);
        await copyFile(file, path.join(dir, `${name}.before-edit-${time}${ext}`), constants.COPYFILE_EXCL);
        backedUp = true;
      }
      await writeFile(partial, bytes);
      await rename(partial, file);
    } catch (e: any) {
      await rm(partial, { force: true });
      throw new BeehiveError('WRITE_FAILED', ['EPERM', 'EBUSY', 'EACCES'].includes(e.code)
        ? 'The file could not be written. Close it in Excel or other programs, check that it is not read-only, and try again.'
        : `The file could not be written: ${e.message}`);
    }
  }

  /** Writes to disk, then rebuilds the tables from the file so the view is exactly what was saved. */
  async function persist() {
    try { await save(); }
    finally { await reload(); }
  }

  async function transaction(word: string): Promise<boolean> {
    if (word === 'BEGIN') {
      if (inTransaction) throw new BeehiveError('INVALID_INPUT', 'A transaction is already open');
      await session.call('savepoint', 'save', 'beehive_tx');
      return (inTransaction = true);
    }
    if (!inTransaction) throw new BeehiveError('INVALID_INPUT', 'No transaction is open');
    if (word === 'ROLLBACK') {
      await session.call('savepoint', 'undo', 'beehive_tx');
      return (inTransaction = false);
    }
    await session.call('savepoint', 'keep', 'beehive_tx');
    inTransaction = false;
    await persist();
    return false;
  }

  return {
    listTables: () => queue(async () => { await fresh(); return session.listTables(); }),
    describeTable: (s, t) => queue(async () => { await fresh(); return session.describeTable(s, t); }),
    completion: () => queue(async () => { await fresh(); return session.completion(); }),
    browse: (request) => queue(async () => {
      await fresh();
      const result = await session.browse(request);
      shown.set(request.table, version);
      return result;
    }),
    execute: (sql, options) => queue(async (): Promise<Omit<ExecuteResult, 'durationMs'>> => {
      await fresh();
      const word = /^\s*(begin|commit|end|rollback)(\s+transaction)?\s*;?\s*$/i.exec(sql)?.[1].toUpperCase();
      if (word) {
        const command = word === 'END' ? 'COMMIT' : word;
        const open = await transaction(command);
        return { results: [{ columns: [], rows: [], affected: null, command, truncated: false }], inTransaction: open };
      }
      if (!options.autoCommit && !inTransaction && /\b(insert|update|delete|replace)\b/i.test(sql)) await transaction('BEGIN');
      const start = await session.call('totalChanges');
      await session.call('savepoint', 'save', 'beehive_run');
      let out;
      try { out = await session.execute(sql, { ...options, autoCommit: true }); }
      catch (e: any) {
        // A cancelled query has already taken the whole process with it.
        if (e.code !== 'CANCELLED') await session.call('savepoint', 'undo', 'beehive_run');
        throw e;
      }
      const wrote = (await session.call('totalChanges')) !== start;
      await session.call('savepoint', 'keep', 'beehive_run');
      if (wrote && !inTransaction) await persist();
      return { ...out, inTransaction };
    }),
    applyChanges: (schema, table, changes) => queue(async () => {
      const addressed = changes.some((c) => c.kind !== 'insert');
      if (addressed && !inTransaction && (await stampOf(file)) !== stamp) { await reload(); throw changedOutside(); }
      // Row numbers move after a save, so edits must come from the current view.
      if (addressed && shown.get(table) !== version) throw new BeehiveError('CONFLICT', 'The data changed since this page was loaded. Refresh and try again. Nothing was saved.');
      await fresh();
      await session.applyChanges(schema, table, changes);
      if (!inTransaction) await persist();
    }),
    applyDdl: async () => { throw new BeehiveError('UNSUPPORTED', 'Tables in JSON and Excel files cannot be created or restructured here'); },
    cancel: () => session.cancel(),
    close: () => session.close(),
  };
}
