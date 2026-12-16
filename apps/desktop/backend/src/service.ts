import { writeFile } from 'node:fs/promises';
import type { BrowseRequest, ExecuteResult, RowChange } from '../../../../packages/contracts/src/index';
import { BeehiveError, type Session } from '../../../../packages/database-core/src/index';
import { isReadOnlyRedis, isReadOnlySql, statements } from '../../../../packages/database-core/src/safety';
import { mysqlPlan, postgresPlan, sqlitePlan } from '../../../../packages/database-core/src/plan';
import { buildDdl, type DdlFlavor } from '../../../../packages/database-core/src/ddl';
import { Registry } from './registry';
import { Store } from './store';
import { openTunnel } from './tunnel';
import { DEFAULT_PORT, NATIVE_READ_ONLY, family, type ConnectionProfile, type ProviderId } from '../../../../packages/contracts/src/index';
import { checkForUpdate, openReleasePage } from './update';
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
  const sshSecrets = new Map<string, string | undefined>();

  /** Opens the SSH tunnel first when the connection uses one, and closes it with the session. */
  const connect = async (profile: ConnectionProfile, password?: string, sshSecret?: string) => {
    const provider = registry.load(profile.provider);
    if (!profile.sshHost || profile.file) return provider.connect(profile, password);
    const port = profile.port ?? DEFAULT_PORT[profile.provider] ?? 3306;
    const tunnel = await openTunnel({ ...profile, port }, sshSecret);
    try {
      const s = await provider.connect({ ...profile, port, via: { host: tunnel.host, port: tunnel.port } }, password);
      const close = s.close.bind(s);
      s.close = async () => { try { await close(); } finally { tunnel.close(); } };
      return s;
    } catch (e) { tunnel.close(); throw e; }
  };
  /** Read-only connections that have not been unlocked. */
  const locked = new Set<string>();

  /** Asks the database itself to refuse writes, where it can; the checks here apply either way. */
  const setReadOnly = async (s: Session, provider: string, on: boolean) => {
    const f = NATIVE_READ_ONLY.includes(provider as ProviderId) ? family(provider) : undefined;
    const sql = f === 'postgresql' ? `SET default_transaction_read_only = ${on ? 'on' : 'off'}`
      : f === 'mysql' ? `SET SESSION TRANSACTION ${on ? 'READ ONLY' : 'READ WRITE'}`
        : f === 'sqlite' ? `PRAGMA query_only = ${on ? 'ON' : 'OFF'}` : undefined;
    if (sql) await s.execute(sql, { maxRows: 1, autoCommit: true });
  };
  const writable = (id: string) => {
    if (locked.has(id)) throw new BeehiveError('READ_ONLY', 'This connection is read-only. Unlock writing first. Nothing was changed.');
  };

  const backupContext = (id: string): BackupContext => {
    session(id);
    const profile = store.connection(id);
    const password = passwords.get(id);
    return { profile, password, connect: (file) => connect(file ? { ...profile, file } : profile, password, sshSecrets.get(id)) };
  };

  /** Command line tools connect by themselves, so they get a tunnel for as long as they run. */
  const routed = async <T>(id: string, work: (context: BackupContext) => Promise<T>) => {
    const context = backupContext(id);
    const { profile } = context;
    if (!profile.sshHost || profile.file) return work(context);
    const port = profile.port ?? DEFAULT_PORT[profile.provider] ?? 3306;
    const tunnel = await openTunnel({ ...profile, port }, sshSecrets.get(id));
    try { return await work({ ...context, profile: { ...profile, port, via: { host: tunnel.host, port: tunnel.port } } }); }
    finally { tunnel.close(); }
  };

  const target = (id: string): Target => {
    session(id); // only for connections the user has opened
    const profile = store.connection(id);
    return { provider: profile.provider, connect: () => connect(profile, passwords.get(id), sshSecrets.get(id)) };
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
    sshSecrets.delete(id);
    locked.delete(id);
    await s?.close().catch(() => {});
  };

  const flavor = (id: string): DdlFlavor => family(id) as DdlFlavor;
  const ddl = (p: any) => buildDdl(flavor(store.connection(p.id).provider), p.change);

  const methods: Record<string, (p: any) => unknown> = {
    'update.check': (p) => checkForUpdate(String(p.current)),
    'update.open': (p) => openReleasePage(String(p.url)),
    'providers.list': () => registry.list(),
    'connections.list': () => store.connections().map((c) => ({ ...c, connected: sessions.has(c.id), locked: locked.has(c.id) })),
    'connections.lock': async (p) => {
      const s = session(p.id);
      const on = p.locked !== false;
      if (on) locked.add(p.id);
      await setReadOnly(s, store.connection(p.id).provider, on);
      if (!on) locked.delete(p.id);
    },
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
      const s = await connect(profile, p.password, p.sshSecret);
      await s.close();
    },
    'connections.open': async (p) => {
      const profile = store.connection(p.id);
      const next = await connect(profile, p.password, p.sshSecret);
      if (profile.readOnly) {
        try { await setReadOnly(next, profile.provider, true); }
        catch (e) { await next.close(); throw e; }
      }
      await close(p.id);
      if (profile.readOnly) locked.add(p.id);
      sessions.set(p.id, next);
      passwords.set(p.id, p.password);
      sshSecrets.set(p.id, p.sshSecret);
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
    'schema.apply': (p) => { writable(p.id); return session(p.id).applyDdl(ddl(p)); },
    'query.plan': async (p) => {
      const s = session(p.id);
      const { provider } = store.connection(p.id);
      const sql = String(p.sql).trim().replace(/;\s*$/, '');
      if (statements(sql).length !== 1) throw new BeehiveError('INVALID_INPUT', 'Select one statement to explain');
      if (!/^(\s|--[^\n]*\n|\/\*[\s\S]*?\*\/|\()*(select|with|insert|update|delete)\b/i.test(sql)) {
        throw new BeehiveError('INVALID_INPUT', 'Plans are available for SELECT, INSERT, UPDATE and DELETE');
      }
      if (s.plan) return s.plan(sql);
      // A plan never runs the statement, but the database may still refuse to plan a write when read-only.
      const run = async (explain: string) => (await s.execute(`${explain} ${sql}`, { maxRows: 5000, autoCommit: true })).results[0].rows;
      if (provider === 'postgresql') return postgresPlan((await run('EXPLAIN (FORMAT JSON)'))[0][0]!);
      if (provider === 'mysql' || provider === 'mariadb') return mysqlPlan((await run('EXPLAIN FORMAT=JSON'))[0][0]!);
      if (provider === 'sqlite') return sqlitePlan(await run('EXPLAIN QUERY PLAN'));
      throw new BeehiveError('UNSUPPORTED', 'The query plan viewer is not available for this database yet. Run EXPLAIN in the editor instead.');
    },
    'query.execute': async (p): Promise<ExecuteResult> => {
      const s = session(p.id);
      if (locked.has(p.id) && !(family(store.connection(p.id).provider) === 'redis' ? isReadOnlyRedis : isReadOnlySql)(String(p.sql))) writable(p.id);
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
    'data.apply': (p) => (writable(p.id), session(p.id)).applyChanges(p.schema, p.table, p.changes as RowChange[]),
    'backup.info': (p) => backupInfo(store.connection(p.id)),
    'backup.run': (p) => routed(p.id, (context) => transfers.backup(context, p.path, p.jobId)),
    'backup.restore': async (p) => {
      writable(p.id);
      const context = backupContext(p.id);
      if (context.profile.provider !== 'sqlite') {
        await routed(p.id, (routedContext) => transfers.restoreServer(routedContext, p.path, p.jobId));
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
    'transfer.import': (p) => { writable(p.id); return transfers.importTable(target(p.id), p.request); },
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
