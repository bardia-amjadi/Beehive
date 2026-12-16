import { useCallback, useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Clock3, Database, Eye, Hexagon, Network, PanelLeft, Plug, Plus, Search, Settings as Gear, SquarePen, SunMoon, Table2, TriangleAlert, X } from 'lucide-react';
import { family, type ProviderInfo, type TableRef } from '../../../packages/contracts/src/index';
import { api, errorText, type Connection } from './api';
import { ConnectionDialog } from './ConnectionDialog';
import { TableView } from './TableView';
import { NewTableDialog } from './SchemaDialogs';
import { Confirm, type Question } from './Modal';
import { History } from './History';
import { Diagram } from './Diagram';
import { BackupDialog } from './Backup';
import { Home } from './Home';
import { Palette, type Command } from './Palette';
import { SafetyBar } from './SafetyBar';
import { SettingsPage } from './SettingsPage';
import { loadSettings, storeSettings } from './settings';
import { Sidebar, type ConnectionActions } from './Sidebar';
import { SqlEditor } from './SqlEditor';
import { UpdateNotice } from './Update';
import { Hex, IconButton, isFile, PROVIDER_LABEL } from './ui';
import type { HistoryEntry, TableRef as Ref } from '../../../packages/contracts/src/index';

type Tab = { key: string; connectionId: string; title: string } & (
  | { kind: 'sql'; sql: string }
  | { kind: 'table'; schema: string; table: string }
  | { kind: 'diagram'; schema: string });

let serial = 0;
const systemDark = matchMedia('(prefers-color-scheme: dark)');

export function App() {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [current, setCurrent] = useState('');
  const [settings, setSettings] = useState(loadSettings);
  const [osDark, setOsDark] = useState(systemDark.matches);
  const [dialog, setDialog] = useState<{ edit?: Connection }>();
  const [view, setView] = useState<'home' | 'work' | 'history' | 'settings'>('home');
  const [newTable, setNewTable] = useState<{ connection: Connection; schema: string; tables: Ref[] }>();
  const [backup, setBackup] = useState<Connection>();
  const [palette, setPalette] = useState<{ connection: Connection; tables: Ref[] }[]>();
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
  // Keep the Windows title bar in step with the app theme.
  useEffect(() => {
    try { void getCurrentWindow().setTheme(dark ? 'dark' : 'light').catch(() => {}); } catch { /* not running inside Tauri */ }
  }, [dark]);

  const add = (tab: Tab) => { setTabs((t) => (t.some((x) => x.key === tab.key) ? t : [...t, tab])); setCurrent(tab.key); setView('work'); };
  const newQuery = (c: Connection, sql = '') => add({ kind: 'sql', key: `sql-${++serial}`, connectionId: c.id, title: `${c.name} · query ${serial}`, sql });
  const drop = (connectionId: string) => setTabs((t) => t.filter((x) => x.connectionId !== connectionId));

  const connect = async (c: Connection) => {
    if (c.connected) return;
    await api.open(c.id);
    setVersion((v) => v + 1);
  };

  /** The schema to use when the user did not pick one. */
  const defaultSchema = (c: Connection, tables: Ref[]) => {
    const first = isFile(c.provider) ? 'main' : family(c.provider) === 'redis' ? tables[0]?.schema : family(c.provider) === 'postgresql' ? 'public' : c.provider === 'sqlserver' ? 'dbo' : c.database || tables[0]?.schema;
    if (!first) throw new Error('Set a database in the connection settings first');
    return first;
  };

  const actions: ConnectionActions = {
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
    newTable: (c, schema) => attempt(async () => {
      const tables = await api.tables(c.id);
      const chosen = schema ?? defaultSchema(c, tables);
      setNewTable({ connection: c, schema: chosen, tables: tables.filter((t) => t.schema === chosen) });
    }),
    diagram: (c, schema) => attempt(async () => {
      const chosen = schema ?? defaultSchema(c, await api.tables(c.id));
      add({ kind: 'diagram', key: `diagram-${c.id}-${chosen}`, connectionId: c.id, title: `${chosen} diagram`, schema: chosen });
    }),
    backup: (c) => setBackup(c),
    openTable: (c, t: TableRef) => add({ kind: 'table', key: `table-${c.id}-${t.schema}.${t.name}`, connectionId: c.id, title: t.name, schema: t.schema, table: t.name }),
  };

  const close = (key: string) => {
    const index = tabs.findIndex((t) => t.key === key);
    setTabs(tabs.filter((t) => t.key !== key));
    if (key === current) setCurrent((tabs[index + 1] ?? tabs[index - 1])?.key ?? '');
  };
  const connected = connections.filter((c) => c.connected);
  const target = connected.find((c) => c.id === tabs.find((t) => t.key === current)?.connectionId) ?? connected[0];

  const reuse = (entry: HistoryEntry) => {
    const c = connections.find((x) => x.id === entry.connectionId);
    if (c) attempt(async () => { await connect(c); newQuery(c, entry.sql); });
  };

  const openPalette = () => {
    void Promise.all(connections.filter((c) => c.connected).map(async (connection) => ({ connection, tables: await api.tables(connection.id).catch(() => []) })))
      .then(setPalette);
  };
  const commands: Command[] = [
    ...(palette ?? []).flatMap(({ connection, tables }) => tables.map((t) => ({
      label: t.name, hint: `${connection.name} / ${t.schema}`, icon: t.kind === 'table' ? Table2 : Eye, run: () => actions.openTable(connection, t),
    }))),
    ...connections.map((c) => (c.connected
      ? { label: `New query on ${c.name}`, hint: PROVIDER_LABEL[c.provider], icon: SquarePen, run: () => newQuery(c) }
      : { label: `Connect to ${c.name}`, hint: PROVIDER_LABEL[c.provider], icon: Plug, run: () => actions.connect(c) })),
    ...connections.filter((c) => c.connected).map((c) => ({ label: `Open diagram of ${c.name}`, hint: 'Tables and relationships', icon: Network, run: () => actions.diagram(c) })),
    { label: 'New connection', hint: 'Ctrl N', icon: Plus, run: () => setDialog({}) },
    { label: 'Open history', hint: 'Queries you have run', icon: Clock3, run: () => setView('history') },
    { label: 'Open settings', hint: 'Theme, editor, providers', icon: Gear, run: () => setView('settings') },
    { label: 'Switch theme', hint: dark ? 'to light' : 'to dark', icon: SunMoon, run: () => setSettings((x) => ({ ...x, theme: dark ? 'light' : 'dark' })) },
  ];

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return;
      const k = e.key.toLowerCase();
      if (k === 'n') setDialog({});
      else if (k === 'k') openPalette();
      else if (k === 't' && target) newQuery(target);
      else if (k === 'b') setSidebar((s) => !s);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    // Capture phase, so the editor does not swallow application shortcuts.
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  const active = connections.find((c) => c.id === tabs.find((t) => t.key === current)?.connectionId);
  const rail = (id: typeof view, label: string, icon: typeof Hexagon) =>
    <IconButton icon={icon} label={label} active={view === id} onClick={() => setView(id)} />;

  return (
    <div className="app">
      <div className="body">
        <div className="rail">
          <span className="logo"><Hex color="#f2b134" filled size={30}>B</Hex></span>
          {rail('home', 'Home', Hexagon)}
          {rail('work', 'Workspace', Database)}
          {rail('history', 'Query history', Clock3)}
          <span className="spacer" />
          <IconButton icon={Search} label="Search (Ctrl+K)" onClick={openPalette} />
          <IconButton icon={PanelLeft} label="Toggle explorer (Ctrl+B)" onClick={() => setSidebar(!sidebar)} />
          {rail('settings', 'Settings', Gear)}
        </div>
        {sidebar && (view === 'home' || view === 'work') && <Sidebar connections={connections} version={version} on={actions} />}
        <main>
          {error && <div className="banner" role="alert"><TriangleAlert size={16} /><span>{error}</span><IconButton icon={X} label="Dismiss" onClick={() => setError('')} /></div>}
          {view === 'home' && <Home connections={connections} on={actions} onPalette={openPalette} onReuse={reuse} />}
          {view === 'history' && <History connections={connections} onReuse={reuse} />}
          {view === 'settings' && <SettingsPage settings={settings} providers={providers} onChange={setSettings} />}
          <div className="workspace" hidden={view !== 'work'}>
            <div className="tabs">
              {tabs.map((t) => {
                const Icon = t.kind === 'sql' ? SquarePen : t.kind === 'table' ? Table2 : Network;
                return (
                  <div key={t.key} className="tab" data-on={t.key === current || undefined} style={{ ['--c' as string]: connections.find((c) => c.id === t.connectionId)?.color }}>
                    <button onClick={() => setCurrent(t.key)}><Icon size={14} />{t.title}</button>
                    <IconButton icon={X} label={`Close ${t.title}`} onClick={() => setQuestion({ title: 'Close tab?', body: 'Editor text and unsaved edits in this tab will be lost.', action: 'Close tab', run: () => close(t.key) })} />
                  </div>
                );
              })}
              <IconButton icon={Plus} label="New query (Ctrl+T)" disabled={!target} onClick={() => target && newQuery(target)} />
            </div>
            {!tabs.length && (
              <div className="empty"><Hex color="#f2b134" size={56} /><h3>No open tabs</h3><div>Open a table from the explorer, or press Ctrl+T for a new query.</div></div>
            )}
            {tabs.map((t) => (
              <div key={t.key} className="tabpage" hidden={t.key !== current}>
                <SafetyBar connection={connections.find((c) => c.id === t.connectionId)} onLock={(c, locked) => {
                  if (locked) attempt(() => api.setLocked(c.id, true));
                  else setQuestion({ title: `Allow changes to ${c.name}?`, body: 'Writing stays unlocked until you lock it again or disconnect.', action: 'Unlock writing', run: () => attempt(() => api.setLocked(c.id, false)) });
                }} />
                {t.kind === 'sql'
                  ? <SqlEditor connectionId={t.connectionId} production={connections.find((c) => c.id === t.connectionId)?.environment === 'production'} locked={!!connections.find((c) => c.id === t.connectionId)?.locked} provider={connections.find((c) => c.id === t.connectionId)?.provider ?? 'sqlite'}
                      initialSql={t.sql} settings={settings} dark={dark} active={t.key === current} onRan={() => setVersion((v) => v + 1)} />
                  : t.kind === 'diagram'
                  ? <Diagram connectionId={t.connectionId} schema={t.schema}
                      onOpen={(name) => { const c = connections.find((x) => x.id === t.connectionId); if (c) actions.openTable(c, { schema: t.schema, name, kind: 'table' }); }} />
                  : <TableView production={connections.find((c) => c.id === t.connectionId)?.environment === 'production'} connectionId={t.connectionId} provider={connections.find((c) => c.id === t.connectionId)?.provider ?? 'sqlite'}
                      schema={t.schema} table={t.table} pageSize={settings.pageSize} onChanged={(change) => {
                        setVersion((v) => v + 1);
                        if (change.kind === 'dropTable' || change.kind === 'renameTable') close(t.key);
                      }} />}
              </div>
            ))}
          </div>
        </main>
      </div>
      <footer>
        {view === 'work' && active
          ? <><i className="dot" style={{ background: active.color }} /><span>{active.name}</span><span>{PROVIDER_LABEL[active.provider]}</span>
              <span>{isFile(active.provider) ? active.file : `${active.username ? active.username + '@' : ''}${active.host}:${active.port}/${active.database ?? ''}`}</span></>
          : <span>{connections.filter((c) => c.connected).length} connected</span>}
        <span className="spacer" />
        <span>Ctrl+K to search</span>
      </footer>
      {dialog && (
        <ConnectionDialog initial={dialog.edit} providers={providers} onClose={() => setDialog(undefined)}
          onSaved={() => { if (dialog.edit) drop(dialog.edit.id); setDialog(undefined); void refresh(); }} />
      )}
      {newTable && <NewTableDialog connectionId={newTable.connection.id} provider={newTable.connection.provider} schema={newTable.schema} tables={newTable.tables}
        onClose={() => setNewTable(undefined)} onDone={(name) => {
          setNewTable(undefined);
          setVersion((v) => v + 1);
          actions.openTable(newTable.connection, { schema: newTable.schema, name, kind: 'table' });
        }} />}
      {backup && <BackupDialog connection={backup} onClose={() => setBackup(undefined)} onRestored={() => setVersion((v) => v + 1)} />}
      {palette && <Palette commands={commands} onClose={() => setPalette(undefined)} />}
      <UpdateNotice settings={settings} onChange={setSettings} />
      {question && <Confirm q={question} onClose={() => setQuestion(undefined)} />}
    </div>
  );
}
