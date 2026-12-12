import { useCallback, useEffect, useState } from 'react';
import type { ProviderInfo, TableRef } from '../../../packages/contracts/src/index';
import { api, errorText, type Connection } from './api';
import { ConnectionDialog } from './ConnectionDialog';
import { DataViewer } from './DataViewer';
import { Confirm, type Question } from './Modal';
import { History, SettingsDialog } from './Panels';
import { loadSettings, storeSettings } from './settings';
import { Sidebar, type SidebarActions } from './Sidebar';
import { SqlEditor } from './SqlEditor';

type Tab = { key: string; connectionId: string; title: string } & (
  | { kind: 'sql'; sql: string }
  | { kind: 'table'; schema: string; table: string });

let serial = 0;
const systemDark = matchMedia('(prefers-color-scheme: dark)');

export function App() {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [current, setCurrent] = useState('');
  const [settings, setSettings] = useState(loadSettings);
  const [osDark, setOsDark] = useState(systemDark.matches);
  const [dialog, setDialog] = useState<'history' | 'settings' | { edit?: Connection }>();
  const [question, setQuestion] = useState<Question>();
  const [error, setError] = useState('');
  const [sidebar, setSidebar] = useState(true);
  const [version, setVersion] = useState(0);
  const dark = settings.theme === 'system' ? osDark : settings.theme === 'dark';

  const refresh = useCallback(() => api.connections().then(setConnections), []);
  const attempt = (work: () => Promise<unknown>) => { setError(''); work().then(refresh).catch((e) => setError(errorText(e))); };

  useEffect(() => {
    attempt(async () => setProviders(await api.providers()));
    const change = () => setOsDark(systemDark.matches);
    systemDark.addEventListener('change', change);
    return () => systemDark.removeEventListener('change', change);
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, [dark]);
  useEffect(() => storeSettings(settings), [settings]);

  const add = (tab: Tab) => { setTabs((t) => (t.some((x) => x.key === tab.key) ? t : [...t, tab])); setCurrent(tab.key); };
  const newQuery = (c: Connection, sql = '') => add({ kind: 'sql', key: `sql-${++serial}`, connectionId: c.id, title: `${c.name} · query ${serial}`, sql });
  const drop = (connectionId: string) => setTabs((t) => t.filter((x) => x.connectionId !== connectionId));

  const connect = async (c: Connection) => {
    if (c.connected) return;
    await api.open(c.id);
    setVersion((v) => v + 1);
  };

  const actions: SidebarActions = {
    connect: (c) => attempt(() => connect(c)),
    disconnect: (c) => setQuestion({
      title: `Disconnect ${c.name}?`, body: 'Its tabs will close. Uncommitted transactions are rolled back and unsaved edits are lost.', action: 'Disconnect',
      run: () => attempt(async () => { await api.close(c.id); drop(c.id); }),
    }),
    edit: (c) => setDialog({ edit: c }),
    duplicate: (c) => attempt(() => api.duplicate(c.id)),
    remove: (c) => setQuestion({
      title: 'Delete connection?', body: `"${c.name}" and its stored password will be removed. The database itself is not touched.`, action: 'Delete',
      run: () => attempt(async () => { await api.remove(c.id); drop(c.id); }),
    }),
    query: (c) => newQuery(c),
    openTable: (c, t: TableRef) => add({ kind: 'table', key: `table-${c.id}-${t.schema}.${t.name}`, connectionId: c.id, title: t.name, schema: t.schema, table: t.name }),
  };

  const close = (key: string) => {
    const index = tabs.findIndex((t) => t.key === key);
    setTabs(tabs.filter((t) => t.key !== key));
    if (key === current) setCurrent((tabs[index + 1] ?? tabs[index - 1])?.key ?? '');
  };
  const connected = connections.filter((c) => c.connected);
  const target = connected.find((c) => c.id === tabs.find((t) => t.key === current)?.connectionId) ?? connected[0];

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return;
      const k = e.key.toLowerCase();
      if (k === 'n') setDialog({});
      else if (k === 't' && target) newQuery(target);
      else if (k === 'b') setSidebar((s) => !s);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  return (
    <div className="app">
      <header>
        <button title="Toggle sidebar (Ctrl+B)" aria-label="Toggle sidebar" onClick={() => setSidebar(!sidebar)}>☰</button>
        <span className="brand">⬢ Beehive</span>
        <button disabled={!target} title="Ctrl+T" onClick={() => target && newQuery(target)}>New query</button>
        <span className="spacer" />
        <button onClick={() => setDialog('history')}>History</button>
        <button onClick={() => setDialog('settings')}>Settings</button>
      </header>
      {error && <div className="banner error" role="alert">{error}<button onClick={() => setError('')}>×</button></div>}
      <div className="body">
        {sidebar && <Sidebar connections={connections} version={version} on={actions} />}
        <main>
          <nav>
            {tabs.map((t) => (
              <div key={t.key} className={`tab ${t.key === current ? 'on' : ''}`} style={{ borderTopColor: connections.find((c) => c.id === t.connectionId)?.color }}>
                <button onClick={() => setCurrent(t.key)}>{t.title}</button>
                <button aria-label={`Close ${t.title}`} onClick={() => setQuestion({ title: 'Close tab?', body: 'Editor text and unsaved edits in this tab will be lost.', action: 'Close', run: () => close(t.key) })}>×</button>
              </div>
            ))}
          </nav>
          {!tabs.length && <div className="empty"><h1>⬢</h1><p>Connect to a database, then open a table or start a query.</p><p className="muted">Ctrl+N new connection · Ctrl+T new query · Ctrl+B sidebar</p></div>}
          {tabs.map((t) => (
            <div key={t.key} className="tabpage" hidden={t.key !== current}>
              {t.kind === 'sql'
                ? <SqlEditor connectionId={t.connectionId} provider={connections.find((c) => c.id === t.connectionId)?.provider ?? 'sqlite'}
                    initialSql={t.sql} settings={settings} dark={dark} active={t.key === current} onRan={() => setVersion((v) => v + 1)} />
                : <DataViewer connectionId={t.connectionId} schema={t.schema} table={t.table} pageSize={settings.pageSize} />}
            </div>
          ))}
        </main>
      </div>
      {typeof dialog === 'object' && (
        <ConnectionDialog initial={dialog.edit} providers={providers} onClose={() => setDialog(undefined)}
          onSaved={() => { if (dialog.edit) drop(dialog.edit.id); setDialog(undefined); void refresh(); }} />
      )}
      {dialog === 'history' && <History connections={connections} onClose={() => setDialog(undefined)}
        onReuse={(entry) => {
          const c = connections.find((x) => x.id === entry.connectionId)!;
          setDialog(undefined);
          attempt(async () => { await connect(c); newQuery(c, entry.sql); });
        }} />}
      {dialog === 'settings' && <SettingsDialog settings={settings} providers={providers} onChange={setSettings} onClose={() => setDialog(undefined)} />}
      {question && <Confirm q={question} onClose={() => setQuestion(undefined)} />}
    </div>
  );
}
