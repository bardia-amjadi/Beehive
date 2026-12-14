import type { DiagramTable } from '../../../packages/contracts/src/index';

export const WIDTH = 250, HEAD = 34, ROW = 22;
const MAX_ROWS = 14, GAP_X = 110, GAP_Y = 36;
export type Point = { x: number; y: number };

/** Long tables are shortened, but key columns are always kept. */
export function visibleColumns(t: DiagramTable) {
  if (t.columns.length <= MAX_ROWS) return t.columns;
  const keys = new Set(t.foreignKeys.flatMap((f) => f.columns));
  let room = MAX_ROWS - t.columns.filter((c) => c.primaryKey || keys.has(c.name)).length;
  return t.columns.filter((c) => c.primaryKey || keys.has(c.name) || room-- > 0);
}

export function nodeHeight(t: DiagramTable) {
  const shown = visibleColumns(t).length;
  return HEAD + ROW * (shown + (shown < t.columns.length ? 1 : 0)) + 6;
}

/** Referenced tables go left of the tables that reference them; unrelated tables come last. */
export function layout(tables: DiagramTable[]): Record<string, Point> {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const parents = (t: DiagramTable) => t.foreignKeys.map((f) => f.refTable).filter((n) => n !== t.name && byName.has(n));
  const referenced = new Set(tables.flatMap(parents));
  const rank = new Map<string, number>();
  const visit = (name: string, path: Set<string>): number => {
    if (rank.has(name)) return rank.get(name)!;
    if (path.has(name)) return 0; // a cycle: break it here
    path.add(name);
    const r = Math.max(0, ...parents(byName.get(name)!).map((p) => visit(p, path) + 1));
    path.delete(name);
    rank.set(name, r);
    return r;
  };
  const linked = tables.filter((t) => referenced.has(t.name) || parents(t).length);
  linked.forEach((t) => visit(t.name, new Set()));

  const columns: DiagramTable[][] = [];
  for (const t of linked) (columns[rank.get(t.name)!] ??= []).push(t);
  const places: Record<string, Point> = {};
  let x = 0;
  for (const column of columns.filter(Boolean)) {
    // Order by where the parents sit, to reduce crossing lines.
    const weight = (t: DiagramTable) => {
      const ys = parents(t).map((p) => places[p]?.y).filter((y) => y !== undefined);
      return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0;
    };
    column.sort((a, b) => weight(a) - weight(b));
    let y = 0;
    for (const t of column) { places[t.name] = { x, y }; y += nodeHeight(t) + GAP_Y; }
    x += WIDTH + GAP_X;
  }
  const height = Math.max(640, ...linked.map((t) => places[t.name].y + nodeHeight(t)));
  let y = 0;
  for (const t of tables.filter((t) => !places[t.name])) {
    if (y && y + nodeHeight(t) > height) { x += WIDTH + GAP_X / 2; y = 0; }
    places[t.name] = { x, y };
    y += nodeHeight(t) + GAP_Y;
  }
  return places;
}
