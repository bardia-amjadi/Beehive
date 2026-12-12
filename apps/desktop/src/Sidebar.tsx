import { useEffect, useState } from 'react';
import type { TableDetail, TableRef } from '../../../packages/contracts/src/index';
import { api, errorText, type Connection } from './api';

function TableNode({ id, t, onOpen }: { id: string; t: TableRef; onOpen(t: TableRef): void }) {
  const [expanded, setExpanded] = useState(false);
  const [d, setD] = useState<TableDetail>();
  const [error, setError] = useState('');
  const toggle = () => {
    setExpanded(!expanded);
    if (!expanded) api.table(id, t.schema, t.name).then(setD, (e) => setError(errorText(e)));
  };
  return (
    <li>
      <div className="node">
        <button className="twisty" aria-label="Expand" onClick={toggle}>{expanded ? '▾' : '▸'}</button>
        <button className="label" title={`Open ${t.kind} data`} onClick={() => onOpen(t)}>{t.name}{t.kind !== 'table' && <small> {t.kind}</small>}</button>
      </div>
      {expanded && error && <p className="error">{error}</p>}
      {expanded && d && (
        <ul>
          {d.columns.map((c) => <li key={c.name} className="leaf">{c.primaryKey ? '🔑 ' : ''}{c.name} <small>{c.type}{c.nullable ? '' : ' not null'}</small></li>)}
          {d.indexes.map((i) => <li key={i.name} className="leaf"><small>{i.unique ? 'unique index' : 'index'}</small> {i.name} <small>({i.columns.join(', ')})</small></li>)}
          {d.foreignKeys.map((f) => <li key={f.name} className="leaf"><small>foreign key</small> {f.columns.join(', ')} → {f.refTable}({f.refColumns.join(', ')})</li>)}
        </ul>
      )}
    </li>
  );
}

function Tree({ id, version, onOpen }: { id: string; version: number; onOpen(t: TableRef): void }) {
  const [tables, setTables] = useState<TableRef[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
    api.tables(id).then(setTables, (e) => setError(errorText(e)));
  }, [id, version]);
  if (error) return <p className="error">{error}</p>;
  if (!tables) return <p className="muted">Loading…</p>;
  if (!tables.length) return <p className="muted">No tables yet.</p>;
  return (
    <ul className="tree">
      {[...new Set(tables.map((t) => t.schema))].map((schema) => (
        <li key={schema}>
          <details open>
            <summary>{schema}</summary>
            {/* Keyed by version so a refresh re-reads expanded tables too. */}
            <ul>{tables.filter((t) => t.schema === schema).map((t) => <TableNode key={`${t.name}-${version}`} id={id} t={t} onOpen={onOpen} />)}</ul>
          </details>
        </li>
      ))}
    </ul>
  );
}

export interface SidebarActions {
  connect(c: Connection): void; disconnect(c: Connection): void; edit(c?: Connection): void;
  duplicate(c: Connection): void; remove(c: Connection): void; query(c: Connection): void;
  openTable(c: Connection, t: TableRef): void;
}

export function Sidebar({ connections, version, on }: { connections: Connection[]; version: number; on: SidebarActions }) {
  const [filter, setFilter] = useState('');
  const [refresh, setRefresh] = useState<Record<string, number>>({});
  const shown = connections.filter((c) => c.name.toLowerCase().includes(filter.toLowerCase()));
  const groups = [
    ['Favorites', shown.filter((c) => c.favorite)] as const,
    ...[...new Set(shown.filter((c) => !c.favorite).map((c) => c.group || 'Connections'))].sort()
      .map((g) => [g, shown.filter((c) => !c.favorite && (c.group || 'Connections') === g)] as const),
  ].filter(([, list]) => list.length);

  return (
    <aside>
      <div className="row">
        <input placeholder="Search connections" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="primary" title="New connection (Ctrl+N)" onClick={() => on.edit()}>+</button>
      </div>
      {!connections.length && <p className="muted">No saved connections. Press + to add one.</p>}
      {groups.map(([group, list]) => (
        <section key={group}>
          <h3>{group}</h3>
          {list.map((c) => (
            <div key={c.id} className="connection">
              <div className="node">
                <span className={`dot ${c.connected ? 'live' : ''}`} style={{ borderColor: c.color, background: c.connected ? c.color : 'transparent' }} />
                <button className="label" title={c.description} onClick={() => on.connect(c)}>{c.name}</button>
                <details className="menu">
                  <summary aria-label={`Actions for ${c.name}`}>⋯</summary>
                  <div onClick={(e) => e.currentTarget.parentElement!.removeAttribute('open')}>
                    {c.connected ? (
                      <>
                        <button onClick={() => on.query(c)}>New query</button>
                        <button onClick={() => setRefresh((r) => ({ ...r, [c.id]: (r[c.id] ?? 0) + 1 }))}>Refresh schema</button>
                        <button onClick={() => on.disconnect(c)}>Disconnect</button>
                      </>
                    ) : <button onClick={() => on.connect(c)}>Connect</button>}
                    <button onClick={() => on.edit(c)}>Edit</button>
                    <button onClick={() => on.duplicate(c)}>Duplicate</button>
                    <button onClick={() => on.remove(c)}>Delete</button>
                  </div>
                </details>
              </div>
              {c.connected && <Tree id={c.id} version={version + (refresh[c.id] ?? 0)} onOpen={(t) => on.openTable(c, t)} />}
            </div>
          ))}
        </section>
      ))}
    </aside>
  );
}
