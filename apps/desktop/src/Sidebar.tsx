import { useEffect, useState } from 'react';
import {
  ChevronRight, Columns3, Copy, DatabaseBackup, Eye, KeyRound, Layers, Link2, ListTree, Network, Pencil, Plug, Plus, RefreshCw, Search,
  SquarePen, Table2, Trash2, Unplug,
} from 'lucide-react';
import type { TableDetail, TableRef } from '../../../packages/contracts/src/index';
import { api, errorText, type Connection } from './api';
import { Hex, IconButton, isDataFile, Menu, PROVIDER_SHORT, type MenuItem } from './ui';

function TableNode({ id, t, onOpen }: { id: string; t: TableRef; onOpen(t: TableRef): void }) {
  const [expanded, setExpanded] = useState(false);
  const [d, setD] = useState<TableDetail>();
  const [error, setError] = useState('');
  const Icon = t.kind === 'table' ? Table2 : Eye;
  const toggle = () => {
    setExpanded(!expanded);
    if (!expanded) api.table(id, t.schema, t.name).then(setD, (e) => setError(errorText(e)));
  };
  return (
    <li>
      <div className="node">
        <button className="twisty" aria-label={`Expand ${t.name}`} aria-expanded={expanded} onClick={toggle}><ChevronRight size={14} /></button>
        <button className="label" title={`Open ${t.kind} data`} onClick={() => onOpen(t)}><Icon size={14} className="kind" />{t.name}</button>
      </div>
      {expanded && error && <p className="bad">{error}</p>}
      {expanded && d && (
        <ul className="details">
          {d.columns.map((c) => (
            <li key={c.name} title={c.nullable ? c.type : `${c.type}, not null`}>
              {c.primaryKey ? <KeyRound size={12} className="key" /> : <Columns3 size={12} />}<span>{c.name}</span><em>{c.type}</em>
            </li>
          ))}
          {d.indexes.map((i) => <li key={i.name} title={`${i.unique ? 'Unique index' : 'Index'} on ${i.columns.join(', ')}`}><ListTree size={12} /><span>{i.name}</span><em>{i.unique ? 'unique' : 'index'}</em></li>)}
          {d.foreignKeys.map((f) => <li key={f.name} title={`Foreign key to ${f.refTable}(${f.refColumns.join(', ')})`}><Link2 size={12} /><span>{f.columns.join(', ')}</span><em>→ {f.refTable}</em></li>)}
        </ul>
      )}
    </li>
  );
}

function Tree({ id, version, filter, onOpen, onNew, onDiagram, readOnly }: { id: string; version: number; filter: string; onOpen(t: TableRef): void; onNew(schema: string): void; onDiagram(schema: string): void; readOnly: boolean }) {
  const [tables, setTables] = useState<TableRef[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
    api.tables(id).then(setTables, (e) => setError(errorText(e)));
  }, [id, version]);
  if (error) return <p className="bad hint">{error}</p>;
  if (!tables) return <p className="hint">Reading schema…</p>;
  const shown = tables.filter((t) => t.name.toLowerCase().includes(filter));
  if (!shown.length) return <p className="hint">{tables.length ? 'No matching tables.' : 'No tables yet.'}</p>;
  return (
    <div className="schema-tree">
      {[...new Set(shown.map((t) => t.schema))].map((schema) => {
        const list = shown.filter((t) => t.schema === schema);
        return (
          <details open key={schema}>
            <summary><ChevronRight size={14} /><Layers size={14} />{schema}<span className="count">{list.length}</span>
              <span onClick={(e) => e.preventDefault()}><IconButton icon={Network} label={`Diagram of ${schema}`} onClick={() => onDiagram(schema)} />{!readOnly && <IconButton icon={Plus} label={`New table in ${schema}`} onClick={() => onNew(schema)} />}</span></summary>
            {/* Keyed by version so a refresh re-reads expanded tables too. */}
            <ul>{list.map((t) => <TableNode key={`${t.name}-${version}`} id={id} t={t} onOpen={onOpen} />)}</ul>
          </details>
        );
      })}
    </div>
  );
}

export interface ConnectionActions {
  connect(c: Connection): void; disconnect(c: Connection): void; edit(c?: Connection): void;
  duplicate(c: Connection): void; remove(c: Connection): void; query(c: Connection): void;
  openTable(c: Connection, t: TableRef): void;
  newTable(c: Connection, schema?: string): void;
  diagram(c: Connection, schema?: string): void;
  backup(c: Connection): void;
}

export function connectionMenu(c: Connection, on: ConnectionActions, refresh?: () => void): MenuItem[] {
  return [
    ...(c.connected
      ? [{ label: 'New query', icon: SquarePen, run: () => on.query(c) },
        ...(isDataFile(c.provider) ? [] : [{ label: 'New table', icon: Table2, run: () => on.newTable(c) }]),
        { label: 'Diagram', icon: Network, run: () => on.diagram(c) },
        ...(isDataFile(c.provider) ? [] : [{ label: 'Back up or restore', icon: DatabaseBackup, run: () => on.backup(c) }]),
        ...(refresh ? [{ label: 'Refresh schema', icon: RefreshCw, run: refresh }] : []),
        { label: 'Disconnect', icon: Unplug, run: () => on.disconnect(c) }]
      : [{ label: 'Connect', icon: Plug, run: () => on.connect(c) }]),
    { label: 'Edit', icon: Pencil, run: () => on.edit(c) },
    { label: 'Duplicate', icon: Copy, run: () => on.duplicate(c) },
    { label: 'Delete', icon: Trash2, run: () => on.remove(c), danger: true },
  ];
}

export function Sidebar({ connections, version, on }: { connections: Connection[]; version: number; on: ConnectionActions }) {
  const [filter, setFilter] = useState('');
  const [refresh, setRefresh] = useState<Record<string, number>>({});
  const needle = filter.toLowerCase();
  // Connected databases stay visible so the box also filters their tables.
  const shown = connections.filter((c) => c.connected || c.name.toLowerCase().includes(needle));
  const groups = [
    ['Favorites', shown.filter((c) => c.favorite)] as const,
    ...[...new Set(shown.filter((c) => !c.favorite).map((c) => c.group || 'Connections'))].sort()
      .map((g) => [g, shown.filter((c) => !c.favorite && (c.group || 'Connections') === g)] as const),
  ].filter(([, list]) => list.length);

  return (
    <aside>
      <div className="aside-head"><h2>Explorer</h2><IconButton icon={Plus} label="New connection (Ctrl+N)" onClick={() => on.edit()} /></div>
      <div className="search"><Search size={14} /><input placeholder="Filter connections and tables" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
      <div className="aside-scroll">
        {!connections.length && <p className="hint">No saved connections yet. Press + to add one.</p>}
        {groups.map(([group, list]) => (
          <section key={group}>
            <h3>{group}</h3>
            {list.map((c) => (
              <div key={c.id}>
                <div className="connection" data-live={c.connected || undefined}>
                  <button className="label" title={c.description || (c.connected ? 'Connected' : 'Click to connect')} onClick={() => on.connect(c)}>
                    <Hex color={c.color} filled={c.connected} size={20}>{PROVIDER_SHORT[c.provider]}</Hex>
                    <span>{c.name}</span>
                    {c.environment === 'production' && <em className="env">PROD</em>}
                  </button>
                  <Menu label={`Actions for ${c.name}`} items={connectionMenu(c, on, () => setRefresh((r) => ({ ...r, [c.id]: (r[c.id] ?? 0) + 1 })))} />
                </div>
                {c.connected && <Tree id={c.id} version={version + (refresh[c.id] ?? 0)} filter={needle} onOpen={(t) => on.openTable(c, t)} onNew={(schema) => on.newTable(c, schema)} onDiagram={(schema) => on.diagram(c, schema)} readOnly={isDataFile(c.provider)} />}
              </div>
            ))}
          </section>
        ))}
      </div>
    </aside>
  );
}
