import type { BrowseRequest, ExecuteResult, RowChange } from '../../../../packages/contracts/src/index';
import { BeehiveError, type Session } from '../../../../packages/database-core/src/index';
import { Registry } from './registry';
import { Store } from './store';

export function createService(dataDir: string, providersDir: string) {
  const store = new Store(dataDir);
  const registry = new Registry(providersDir);
  const sessions = new Map<string, Session>();

  const session = (id: string) => {
    const s = sessions.get(id);
    if (!s) throw new BeehiveError('NOT_CONNECTED', 'Not connected');
    return s;
  };
  const close = async (id: string) => {
    const s = sessions.get(id);
    sessions.delete(id);
    await s?.close().catch(() => {});
  };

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
    },
    'connections.close': (p) => close(p.id),
    'schema.tables': (p) => session(p.id).listTables(),
    'schema.table': (p) => session(p.id).describeTable(p.schema, p.table),
    'schema.completion': (p) => session(p.id).completion(),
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
