import { writeFile } from 'node:fs/promises';
import type { BrowseRequest, ExecuteResult, RowChange } from '../../../../packages/contracts/src/index';
import { BeehiveError, type Session } from '../../../../packages/database-core/src/index';
import { buildDdl, type DdlFlavor } from '../../../../packages/database-core/src/ddl';
import { Registry } from './registry';
import { Store } from './store';
import { createTransfers, type Target } from './transfer';
import { backupInfo, type BackupContext } from './transfer/backup';

const DIAGRAM_LIMIT = 150;

export function createService(dataDir: string, providersDir: string) {
  const store = new Store(dataDir);
  const registry = new Registry(providersDir);
  const sessions = new Map<string, Session>();
  // Held in memory only while connected, so import and export can open their own session.
  const passwords = new Map<string, string | undefined>();
  const transfers = createTransfers();

  const backupContext = (id: string): BackupContext => {
    session(id);
    const profile = store.connection(id);
    const password = passwords.get(id);
    return { profile, password, connect: (file) => registry.load(profile.provider).connect(file ? { ...profile, file } : profile, password) };
  };

  const target = (id: string): Target => {
    session(id); // only for connections the user has opened
    const profile = store.connection(id);
    return { provider: profile.provider, connect: () => registry.load(profile.provider).connect(profile, passwords.get(id)) };
  };

  const session = (id: string) => {
    const s = sessions.get(id);
    if (!s) throw new BeehiveError('NOT_CONNECTED', 'Not connected');
    return s;
  };
  const close = async (id: string) => {
    const s = sessions.get(id);
    sessions.delete(id);
    passwords.delete(id);
    await s?.close().catch(() => {});
  };

  const flavor = (id: string): DdlFlavor => (id === 'mariadb' ? 'mysql' : id as DdlFlavor);
  const ddl = (p: any) => buildDdl(flavor(store.connection(p.id).provider), p.change);

  const methods: Record<string, (p: any) => unknown> = {
    'providers.list': () => registry.list(),
    'connections.list': () => store.connections().map((c) => ({ ...c, connected: sessions.has(c.id) })),
    'connections.save': async (p) => {
      const saved = store.save(p.profile);
      await close(saved.id); // settings may have changed
      return saved;
    },
    'connections.duplicate': (p) => {
      const { id: _, ...source } = store.connection(p.id);
      return store.save({ ...source, name: `${source.name} (copy)` });
    },
    'connections.delete': async (p) => { await close(p.id); store.remove(p.id); },
    'connections.test': async (p) => {
      const profile = store.clean(p.profile);
      const s = await registry.load(profile.provider).connect(profile, p.password);
      await s.close();
    },
    'connections.open': async (p) => {
      const profile = store.connection(p.id);
      const next = await registry.load(profile.provider).connect(profile, p.password);
      await close(p.id);
      sessions.set(p.id, next);
      passwords.set(p.id, p.password);
    },
    'connections.close': (p) => close(p.id),
    'schema.tables': (p) => session(p.id).listTables(),
    'schema.table': (p) => session(p.id).describeTable(p.schema, p.table),
    'schema.completion': (p) => session(p.id).completion(),
    'schema.diagram': async (p) => {
      const s = session(p.id);
      const all = (await s.listTables()).filter((t) => t.schema === p.schema && t.kind === 'table');
      const tables = [];
      for (const t of all.slice(0, DIAGRAM_LIMIT)) {
        const { columns, foreignKeys } = await s.describeTable(t.schema, t.name);
        tables.push({ name: t.name, columns, foreignKeys });
      }
      return { tables, truncated: all.length > DIAGRAM_LIMIT };
    },
    'files.writeSvg': async (p) => {
      if (!String(p.path).toLowerCase().endsWith('.svg')) throw new BeehiveError('INVALID_INPUT', 'The file name must end with .svg');
      await writeFile(p.path, String(p.content), 'utf8');
    },
    'schema.preview': (p) => ddl(p),
    'schema.apply': (p) => session(p.id).applyDdl(ddl(p)),
    'query.execute': async (p): Promise<ExecuteResult> => {
      const s = session(p.id);
      const { name } = store.connection(p.id);
      const startedAt = new Date().toISOString();
      const t0 = performance.now();
      const record = (status: 'ok' | 'error', error: string | null) => store.addHistory({
        connectionId: p.id, connectionName: name, sql: p.sql, startedAt,
        durationMs: Math.round(performance.now() - t0), status, error,
      }, p.historyLimit ?? 1000);
      try {
        const out = await s.execute(p.sql, {
          maxRows: Math.min(Math.max(p.maxRows ?? 1000, 1), 10000), autoCommit: p.autoCommit !== false,
        });
        record('ok', null);
        return { ...out, durationMs: Math.round(performance.now() - t0) };
      } catch (e: any) {
        record('error', e.message);
        throw e;
      }
    },
    'query.cancel': (p) => session(p.id).cancel(),
    'data.browse': (p) => session(p.id).browse(p.request as BrowseRequest),
    'data.apply': (p) => session(p.id).applyChanges(p.schema, p.table, p.changes as RowChange[]),
    'backup.info': (p) => backupInfo(store.connection(p.id)),
    'backup.run': (p) => transfers.backup(backupContext(p.id), p.path, p.jobId),
    'backup.restore': async (p) => {
      const context = backupContext(p.id);
      if (context.profile.provider !== 'sqlite') {
        await transfers.restoreServer(context, p.path, p.jobId);
        return {};
      }
      // The file is replaced, so the open session has to go first and come back after.
      await session(p.id).close();
      sessions.delete(p.id);
      try { return { previous: await transfers.restoreSqlite(context, p.path) }; }
      finally { sessions.set(p.id, await context.connect()); }
    },
    'transfer.export': (p) => transfers.exportTable(target(p.id), p.request),
    'transfer.exportRows': (p) => transfers.exportRows(p),
    'transfer.preview': (p) => transfers.preview(p.path, p.options ?? {}),
    'transfer.import': (p) => transfers.importTable(target(p.id), p.request),
    'transfer.status': (p) => transfers.status(p.jobId),
    'transfer.cancel': (p) => transfers.cancel(p.jobId),
    'history.list': (p) => store.history(p.search),
    'history.favorite': (p) => store.favorite(p.id, p.favorite),
    'history.clear': () => store.clearHistory(),
  };

  return {
    async call(method: string, params: unknown) {
      if (!Object.hasOwn(methods, method)) throw new BeehiveError('UNKNOWN_METHOD', `Unknown method: ${method}`);
      return (await methods[method](params ?? {})) ?? null;
    },
    async shutdown() { await Promise.all([...sessions.keys()].map(close)); },
  };
}
