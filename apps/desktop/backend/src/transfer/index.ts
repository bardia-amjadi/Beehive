/** Long-running import and export jobs. Each job uses its own database session, so the UI stays usable. */
import type {
  BrowseRequest, Cell, ExportRequest, ImportPreview, ImportRequest, ProviderId, RowChange, TransferStatus,
} from '../../../../../packages/contracts/src/index';
import { BeehiveError, type Session } from '../../../../../packages/database-core/src/index';
import { backup, restoreServer, restoreSqlite, type BackupContext } from './backup';
import { openSource } from '../../../../../packages/file-formats/src/readers';
import { createWriter } from './writers';

export interface Target { provider: ProviderId; connect(): Promise<Session>; }

const PAGE = 1000;
const BATCH = 200;

export function createTransfers() {
  const jobs = new Map<string, TransferStatus & { cancelled: boolean; abort: AbortController }>();

  async function job<T>(id: string, run: (tick: (rows: number) => void, signal: AbortSignal) => Promise<T>) {
    if (jobs.has(id)) throw new BeehiveError('INVALID_INPUT', 'This job is already running');
    const state = { rows: 0, cancelled: false, abort: new AbortController() };
    jobs.set(id, state);
    try {
      return await run((rows) => {
        state.rows = rows;
        if (state.cancelled) throw new BeehiveError('CANCELLED', 'Cancelled');
      }, state.abort.signal);
    } finally { jobs.delete(id); }
  }

  return {
    status: (id: string): TransferStatus | null => (jobs.has(id) ? { rows: jobs.get(id)!.rows } : null),
    cancel: (id: string) => { const j = jobs.get(id); if (j) { j.cancelled = true; j.abort.abort(); } },

    backup: (ctx: BackupContext, path: string, jobId: string) => job(jobId, (_, signal) => backup(ctx, path, signal)),
    restoreServer: (ctx: BackupContext, path: string, jobId: string) => job(jobId, (_, signal) => restoreServer(ctx, path, signal)),
    restoreSqlite,

    /** Rows the UI already holds, such as a query result. */
    async exportRows(req: { path: string; format: ExportRequest['format']; columns: string[]; rows: Cell[][] }) {
      const writer = await createWriter({ path: req.path, format: req.format, columns: req.columns.map((name) => ({ name, type: '', nullable: true, defaultValue: null, primaryKey: 0 })) });
      try { await writer.write(req.rows); await writer.finish(); }
      catch (e) { await writer.abort(); throw e; }
      return { rows: req.rows.length };
    },

    exportTable: (target: Target, req: ExportRequest) => job(req.jobId, async (tick) => {
      const session = await target.connect();
      let writer: Awaited<ReturnType<typeof createWriter>> | undefined;
      try {
        let offset = 0;
        for (;;) {
          const browse: BrowseRequest = { schema: req.schema, table: req.table, offset, limit: PAGE, sort: req.sort, filter: req.filter };
          const page = await session.browse(browse);
          writer ??= await createWriter({ path: req.path, format: req.format, columns: page.columns, sql: { provider: target.provider, schema: req.schema, table: req.table } });
          await writer.write(page.rows);
          offset += page.rows.length;
          tick(offset);
          if (!page.hasMore) break;
        }
        await writer.finish();
        return { rows: offset };
      } catch (e) {
        await writer?.abort();
        throw e;
      } finally { await session.close(); }
    }),

    async preview(path: string, options: ImportRequest['options']): Promise<ImportPreview> {
      const source = await openSource(path, options);
      const rows: Cell[][] = [];
      for await (const row of source.rows()) { rows.push(row); if (rows.length === 20) break; }
      return { columns: source.columns, sheets: source.sheets, rows };
    },

    /** All or nothing: one failed row rolls the whole import back. */
    importTable: (target: Target, req: ImportRequest) => job(req.jobId, async (tick) => {
      const source = await openSource(req.path, req.options);
      const session = await target.connect();
      try {
        const { columns } = await session.describeTable(req.schema, req.table);
        const mapped = Object.entries(req.mapping).map(([name, index]) => {
          const column = columns.find((c) => c.name === name);
          if (!column || !Number.isInteger(index) || index < 0 || index >= source.columns.length) throw new BeehiveError('INVALID_INPUT', `Invalid mapping for "${name}"`);
          return { column, index, numericFlag: /bool|bit|int/i.test(column.type) };
        });
        if (!mapped.length) throw new BeehiveError('INVALID_INPUT', 'Map at least one column');
        const values = (row: Cell[]) => Object.fromEntries(mapped.map(({ column, index, numericFlag }) => {
          let v = row[index];
          if (v === '' && req.emptyAsNull) v = null;
          if (numericFlag && v !== null) v = v === 'true' ? '1' : v === 'false' ? '0' : v;
          return [column.name, v];
        }));

        await session.execute('BEGIN', { maxRows: 1, autoCommit: true });
        let done = 0;
        try {
          let batch: RowChange[] = [];
          const flush = async () => {
            if (!batch.length) return;
            try { await session.applyChanges(req.schema, req.table, batch); }
            catch (failure) {
              // Replay one row at a time to name the row that failed.
              for (const [i, change] of batch.entries()) {
                try { await session.applyChanges(req.schema, req.table, [change]); }
                catch (e: any) { throw new BeehiveError('IMPORT_FAILED', `Row ${done + i + 1}: ${e.message}\nNothing was imported.`); }
              }
              throw failure;
            }
            done += batch.length;
            batch = [];
            tick(done);
          };
          for await (const row of source.rows()) {
            batch.push({ kind: 'insert', values: values(row) });
            if (batch.length === BATCH) await flush();
          }
          await flush();
          tick(done);
          await session.execute('COMMIT', { maxRows: 1, autoCommit: true });
          return { rows: done };
        } catch (e) {
          await session.execute('ROLLBACK', { maxRows: 1, autoCommit: true }).catch(() => {});
          throw e;
        }
      } finally { await session.close(); }
    }),
  };
}
