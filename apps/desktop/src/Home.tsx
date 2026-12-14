import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Command, Plus, SquarePen } from 'lucide-react';
import type { HistoryEntry } from '../../../packages/contracts/src/index';
import { api, type Connection } from './api';
import { connectionMenu, type ConnectionActions } from './Sidebar';
import { Hex, Menu, PROVIDER_LABEL, PROVIDER_SHORT } from './ui';

const CELL = 148;

export function Home({ connections, on, onPalette, onReuse }:
  { connections: Connection[]; on: ConnectionActions; onPalette(): void; onReuse(e: HistoryEntry): void }) {
  const comb = useRef<HTMLDivElement>(null);
  const [perRow, setPerRow] = useState(4);
  const [recent, setRecent] = useState<HistoryEntry[]>([]);
  useLayoutEffect(() => {
    const watch = new ResizeObserver(([e]) => setPerRow(Math.min(4, Math.max(2, Math.floor(e.contentRect.width / CELL)))));
    watch.observe(comb.current!);
    return () => watch.disconnect();
  }, []);
  useEffect(() => { api.history('').then((h) => setRecent(h.slice(0, 6)), () => {}); }, []);

  // Alternate rows hold one cell fewer, which is what makes the comb interlock.
  const cells: (Connection | null)[] = [...connections, null];
  const rows: (Connection | null)[][] = [];
  for (let i = 0; i < cells.length;) { const n = rows.length % 2 ? perRow - 1 : perRow; rows.push(cells.slice(i, i + n)); i += n; }
  const live = connections.filter((c) => c.connected);

  return (
    <div className="home">
      <header>
        <div>
          <h1>Your hive</h1>
          <p>{connections.length ? `${connections.length} saved, ${live.length} connected. Select a cell to connect.` : 'Add your first database to fill the comb.'}</p>
        </div>
        <span className="spacer" />
        {live[0] && <button onClick={() => on.query(live[0])}><SquarePen size={15} />New query</button>}
        <button onClick={onPalette}><Command size={15} />Search<kbd>Ctrl K</kbd></button>
      </header>
      <div className="comb" ref={comb}>
        {rows.map((row, i) => (
          <div className={`comb-row ${i % 2 ? 'shift' : ''}`} key={i}>
            {row.map((c) => c ? (
              <div className="cell" key={c.id} data-live={c.connected || undefined} style={{ ['--c' as string]: c.color }}>
                <button className="face" onClick={() => (c.connected ? on.query(c) : on.connect(c))} title={c.description}>
                  <b>{PROVIDER_SHORT[c.provider]}</b>
                  <strong>{c.name}</strong>
                  <small>{c.connected ? 'Connected' : PROVIDER_LABEL[c.provider]}</small>
                </button>
                <span className="cell-menu"><Menu label={`Options for ${c.name}`} items={connectionMenu(c, on)} /></span>
              </div>
            ) : (
              <div className="cell add" key="add">
                <button className="face" onClick={() => on.edit()}><Plus size={26} strokeWidth={1.5} /><strong>Add database</strong></button>
              </div>
            ))}
          </div>
        ))}
      </div>
      <section className="recent">
        <h2>Recent queries</h2>
        {!recent.length && <p className="muted">Queries you run appear here.</p>}
        <ul>
          {recent.map((e) => {
            const c = connections.find((x) => x.id === e.connectionId);
            return (
              <li key={e.id}>
                <button disabled={!c} onClick={() => onReuse(e)}>
                  <Hex color={c?.color ?? '#667'} filled={e.status === 'ok'} size={14} />
                  <code>{e.sql.replace(/\s+/g, ' ').slice(0, 120)}</code>
                  <span>{e.connectionName}</span>
                  <span className={e.status === 'ok' ? '' : 'bad'}>{e.status === 'ok' ? `${e.durationMs} ms` : 'failed'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
