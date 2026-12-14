import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { Download, LayoutGrid, Maximize, Network, RefreshCw, Search, ZoomIn, ZoomOut } from 'lucide-react';
import type { DiagramTable, SchemaDiagram } from '../../../packages/contracts/src/index';
import { api, errorText } from './api';
import { layout, nodeHeight, visibleColumns, HEAD, ROW, WIDTH, type Point } from './diagramLayout';
import { Empty, IconButton } from './ui';

type View = { x: number; y: number; k: number };
const clampZoom = (k: number) => Math.min(2, Math.max(0.2, k));

/** The look of the diagram, shared by the screen and the SVG export. */
const STYLE = `
.node rect.box { fill: var(--panel); stroke: var(--line); }
.node path.head { fill: var(--raised); }
.node text { font: 12px "IBM Plex Mono", Consolas, monospace; fill: var(--text); }
.node text.title { font: 600 13px "IBM Plex Sans", "Segoe UI", sans-serif; }
.node text.type, .node text.more { fill: var(--muted); font-size: 11px; }
.node text.pk { fill: var(--honey-text); font-weight: 600; }
.node text.fk { fill: var(--num); }
.node.on rect.box { stroke: var(--honey); stroke-width: 2; }
.node.dim, .edge.dim { opacity: 0.22; }
.edge { fill: none; stroke: var(--muted); stroke-width: 1.4; }
.edge.on { stroke: var(--honey); stroke-width: 2; }
`;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function Diagram({ connectionId, schema, onOpen }: { connectionId: string; schema: string; onOpen(table: string): void }) {
  const [data, setData] = useState<SchemaDiagram>();
  const [places, setPlaces] = useState<Record<string, Point>>({});
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [selected, setSelected] = useState('');
  const [find, setFind] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const world = useRef<SVGGElement>(null);
  const fitted = useRef(false);
  const storageKey = `beehive.diagram.${connectionId}.${schema}`;

  const load = useCallback(async () => {
    setError('');
    try {
      const next = await api.diagram(connectionId, schema);
      let saved: Record<string, Point> = {};
      try { saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}'); } catch { /* start from the automatic layout */ }
      const auto = layout(next.tables);
      setPlaces(Object.fromEntries(next.tables.map((t) => [t.name, saved[t.name] ?? auto[t.name]])));
      setData(next);
    } catch (e) { setError(errorText(e)); }
  }, [connectionId, schema, storageKey]);
  useEffect(() => { void load(); }, [load]);

  const tables = data?.tables ?? [];
  const byName = useMemo(() => new Map(tables.map((t) => [t.name, t])), [data]);

  const bounds = useCallback(() => {
    const boxes = tables.map((t) => ({ ...places[t.name], h: nodeHeight(t) }));
    const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
    return { x, y, w: Math.max(...boxes.map((b) => b.x + WIDTH)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
  }, [data, places]);

  const fit = useCallback(() => {
    const el = host.current;
    if (!el?.clientWidth || !tables.length) return;
    const b = bounds();
    const k = clampZoom(Math.min(1.2, (el.clientWidth - 64) / b.w, (el.clientHeight - 64) / b.h));
    setView({ k, x: (el.clientWidth - b.w * k) / 2 - b.x * k, y: (el.clientHeight - b.h * k) / 2 - b.y * k });
  }, [bounds, data]);

  useLayoutEffect(() => {
    if (!fitted.current && tables.length && host.current?.clientWidth) { fitted.current = true; fit(); }
  }, [data, places, fit]);

  const zoom = useCallback((factor: number, cx?: number, cy?: number) => setView((v) => {
    const el = host.current!;
    const px = cx ?? el.clientWidth / 2, py = cy ?? el.clientHeight / 2;
    const k = clampZoom(v.k * factor);
    return { k, x: px - (px - v.x) * (k / v.k), y: py - (py - v.y) * (k / v.k) };
  }), []);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    // A native listener, because React's wheel handler cannot prevent scrolling.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoom, !!data]);

  const remember = (next: Record<string, Point>) => {
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* positions are a convenience */ }
  };

  const drag = (e: React.PointerEvent, table?: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelected(table ?? '');
    const from = { x: e.clientX, y: e.clientY };
    const start = table ? places[table] : view;
    let last = places;
    const move = (m: PointerEvent) => {
      const dx = m.clientX - from.x, dy = m.clientY - from.y;
      if (table) setPlaces((p) => (last = { ...p, [table]: { x: start.x + dx / view.k, y: start.y + dy / view.k } }));
      else setView((v) => ({ ...v, x: start.x + dx, y: start.y + dy }));
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); if (table && last !== places) remember(last); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };

  const keys = (e: React.KeyboardEvent, name: string) => {
    const step: Record<string, [number, number]> = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] };
    if (e.key === 'Enter') onOpen(name);
    else if (step[e.key]) {
      e.preventDefault();
      const next = { ...places, [name]: { x: places[name].x + step[e.key][0], y: places[name].y + step[e.key][1] } };
      setPlaces(next); remember(next);
    }
  };

  const needle = find.trim().toLowerCase();
  const matches = (t: DiagramTable) => !needle || t.name.toLowerCase().includes(needle) || t.columns.some((c) => c.name.toLowerCase().includes(needle));
  const related = useMemo(() => {
    const set = new Set([selected]);
    for (const t of tables) for (const fk of t.foreignKeys) {
      if (t.name === selected) set.add(fk.refTable);
      if (fk.refTable === selected) set.add(t.name);
    }
    return set;
  }, [data, selected]);

  const center = () => {
    const t = tables.find(matches);
    const el = host.current;
    if (!needle || !t || !el) return;
    setSelected(t.name);
    setView((v) => ({ ...v, x: el.clientWidth / 2 - (places[t.name].x + WIDTH / 2) * v.k, y: el.clientHeight / 2 - (places[t.name].y + nodeHeight(t) / 2) * v.k }));
  };

  const edges = tables.flatMap((child) => child.foreignKeys.flatMap((fk) => {
    const parent = byName.get(fk.refTable);
    if (!parent || fk.refSchema !== schema) return [];
    const rowY = (t: DiagramTable, column: string) => places[t.name].y + HEAD + ROW * Math.max(0, visibleColumns(t).findIndex((c) => c.name === column)) + ROW / 2;
    const a = places[child.name], b = places[parent.name];
    const y1 = rowY(child, fk.columns[0]), y2 = rowY(parent, fk.refColumns[0]);
    // Leave from the sides that face each other; overlapping columns both use the left.
    const apart = Math.abs(a.x - b.x) > WIDTH;
    const s1 = apart && a.x < b.x ? 1 : -1, s2 = apart ? -s1 : -1;
    const x1 = a.x + (s1 > 0 ? WIDTH : 0), x2 = b.x + (s2 > 0 ? WIDTH : 0);
    const bend = Math.max(40, Math.abs(x2 - x1) / 2);
    // Crow's foot on the "many" end, a bar on the "one" end.
    const d = `M${x1} ${y1} C${x1 + s1 * bend} ${y1} ${x2 + s2 * bend} ${y2} ${x2} ${y2}`
      + ` M${x1 + s1 * 11} ${y1} L${x1} ${y1 - 6} M${x1 + s1 * 11} ${y1} L${x1} ${y1 + 6}`
      + ` M${x2 + s2 * 9} ${y2 - 6} L${x2 + s2 * 9} ${y2 + 6}`;
    const on = child.name === selected || parent.name === selected;
    return [{ key: `${child.name}.${fk.name}`, d, on, dim: (!!selected && !on) || !matches(child) && !matches(parent) }];
  }));

  const exportSvg = async () => {
    setError(''); setNotice('');
    try {
      const path = await save({ defaultPath: `${schema}-diagram.svg`, filters: [{ name: 'SVG', extensions: ['svg'] }] });
      if (!path) return;
      const b = bounds();
      const theme = getComputedStyle(document.documentElement);
      const copy = world.current!.cloneNode(true) as SVGGElement;
      copy.removeAttribute('transform');
      copy.querySelectorAll('.on, .dim').forEach((n) => n.classList.remove('on', 'dim'));
      const css = STYLE.replace(/var\((--[\w-]+)\)/g, (_, v) => theme.getPropertyValue(v).trim());
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${b.w + 48}" height="${b.h + 48}" viewBox="${b.x - 24} ${b.y - 24} ${b.w + 48} ${b.h + 48}">`
        + `<style>${css}</style><rect x="${b.x - 24}" y="${b.y - 24}" width="100%" height="100%" fill="${theme.getPropertyValue('--bg').trim()}"/>`
        + `${new XMLSerializer().serializeToString(copy)}</svg>`;
      await api.writeSvg(path, svg);
      setNotice(`Saved ${path}`);
    } catch (e) { setError(errorText(e)); }
  };

  if (!data) return <div className="pane">{error ? <><pre className="notice bad">{error}</pre><button onClick={() => void load()}>Retry</button></> : <p className="hint">Reading the schema…</p>}</div>;
  if (!tables.length) return <Empty icon={Network} title="No tables in this schema">Create a table, then refresh the diagram.</Empty>;

  const relations = tables.reduce((n, t) => n + t.foreignKeys.length, 0);
  return (
    <div className="pane">
      <div className="toolbar">
        <span className="title"><Network size={16} /><strong>{schema}</strong><span className="muted">{tables.length} tables, {relations} relationships</span></span>
        {data.truncated && <span className="badge warn">Showing the first {tables.length} tables</span>}
        <span className="spacer" />
        <form className="filter" onSubmit={(e) => { e.preventDefault(); center(); }}>
          <Search size={14} /><input aria-label="Find a table or column" placeholder="Find table or column" value={find} onChange={(e) => setFind(e.target.value)} />
        </form>
        <IconButton icon={ZoomOut} label="Zoom out" onClick={() => zoom(1 / 1.2)} />
        <span className="muted zoom">{Math.round(view.k * 100)}%</span>
        <IconButton icon={ZoomIn} label="Zoom in" onClick={() => zoom(1.2)} />
        <IconButton icon={Maximize} label="Fit to window" onClick={fit} />
        <IconButton icon={LayoutGrid} label="Arrange automatically" onClick={() => { const auto = layout(tables); setPlaces(auto); remember(auto); fitted.current = false; }} />
        <IconButton icon={RefreshCw} label="Reload schema" onClick={() => void load()} />
        <button onClick={() => void exportSvg()}><Download size={14} />Export SVG</button>
      </div>
      {error && <pre className="notice bad">{error}</pre>}
      {notice && <div className="notice good" role="status">{notice}</div>}
      <div className="diagram" ref={host} onPointerDown={(e) => drag(e)}
        style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${24 * view.k}px ${24 * view.k}px` }}>
        <svg width="100%" height="100%" aria-label={`Relationship diagram of ${schema}`}>
          <style>{STYLE}</style>
          <g ref={world} transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {edges.map((e) => <path key={e.key} d={e.d} className={`edge ${e.on ? 'on' : ''} ${e.dim ? 'dim' : ''}`} />)}
            {tables.map((t) => {
              const p = places[t.name], h = nodeHeight(t), shown = visibleColumns(t);
              const fks = new Set(t.foreignKeys.flatMap((f) => f.columns));
              const dim = !matches(t) || (!!selected && !related.has(t.name));
              return (
                <g key={t.name} className={`node ${selected === t.name ? 'on' : ''} ${dim ? 'dim' : ''}`} transform={`translate(${p.x} ${p.y})`}
                  tabIndex={0} role="button" aria-label={`Table ${t.name}`} onFocus={() => setSelected(t.name)}
                  onPointerDown={(e) => drag(e, t.name)} onDoubleClick={() => onOpen(t.name)} onKeyDown={(e) => keys(e, t.name)}>
                  <rect className="box" width={WIDTH} height={h} rx={9} />
                  <path className="head" d={`M1 ${HEAD - 2}V10a9 9 0 0 1 9 -9H${WIDTH - 10}a9 9 0 0 1 9 9V${HEAD - 2}z`} />
                  <text className="title" x={12} y={21}>{clip(t.name, 28)}</text>
                  {shown.map((c, i) => (
                    <g key={c.name} transform={`translate(0 ${HEAD + i * ROW})`}>
                      <text className={c.primaryKey ? 'pk' : fks.has(c.name) ? 'fk' : ''} x={12} y={15}>{clip(c.name, 18)}{c.nullable ? '?' : ''}</text>
                      <text className="type" x={WIDTH - 12} y={15} textAnchor="end">{clip(c.type.toLowerCase().replace(' auto_increment', ''), 13)}</text>
                    </g>
                  ))}
                  {shown.length < t.columns.length && <text className="more" x={12} y={HEAD + shown.length * ROW + 15}>{t.columns.length - shown.length} more columns</text>}
                </g>
              );
            })}
          </g>
        </svg>
        <p className="diagram-hint">Drag to move, scroll to zoom, double-click a table to open it. <b className="pk">Key</b> <b className="fk">Reference</b> ? allows NULL</p>
      </div>
    </div>
  );
}
