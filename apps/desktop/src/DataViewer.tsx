import { useCallback, useEffect, useState } from 'react';
import type { BrowseRequest, BrowseResult, Cell, FilterOp, RowChange } from '../../../packages/contracts/src/index';
import { api, errorText } from './api';
import { Value } from './Grid';
import { Confirm, type Question } from './Modal';

const OPS: FilterOp[] = ['contains', '=', '<>', '<', '>', 'is null', 'is not null'];
type Edits = Record<number, Record<string, Cell>>;

export function DataViewer({ connectionId, schema, table, pageSize }: { connectionId: string; schema: string; table: string; pageSize: number }) {
  const [data, setData] = useState<BrowseResult>();
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<BrowseRequest['sort']>();
  const [filter, setFilter] = useState<BrowseRequest['filter']>();
  const [draft, setDraft] = useState<{ column: string; op: FilterOp; value: string }>({ column: '', op: 'contains', value: '' });
  const [edits, setEdits] = useState<Edits>({});
  const [inserted, setInserted] = useState<Record<string, Cell>[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [deleted, setDeleted] = useState<Set<number>>(new Set());
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ row: number; column: string; added: boolean }>();
  const [error, setError] = useState('');
  const [question, setQuestion] = useState<Question>();

  const changeCount = Object.keys(edits).length + inserted.length + deleted.size;

  const load = useCallback(async () => {
    setError('');
    setEdits({}); setInserted([]); setDeleted(new Set()); setSelected(new Set()); setEditing(undefined);
    try { setData(await api.browse(connectionId, { schema, table, offset, limit: pageSize, sort, filter })); }
    catch (e) { setData(undefined); setError(errorText(e)); }
  }, [connectionId, schema, table, offset, pageSize, sort, filter]);
  useEffect(() => { void load(); }, [load]);

  /** Moving away from a page drops staged edits, so ask first. */
  const guard = (run: () => void) => {
    if (!changeCount) return run();
    setQuestion({ title: 'Discard unsaved changes?', body: `${changeCount} pending change(s) will be lost.`, action: 'Discard', run });
  };

  if (!data) return <div className="pane">{error ? <><pre className="error">{error}</pre><button onClick={() => void load()}>Retry</button></> : <p className="muted">Loading…</p>}</div>;

  const names = data.columns.map((c) => c.name);
  const visible = data.columns.filter((c) => !hidden.has(c.name));
  const original = (row: number, column: string) => data.rows[row][names.indexOf(column)];
  const keyOf = (row: number) => Object.fromEntries(data.columns.filter((c) => c.primaryKey).map((c) => [c.name, original(row, c.name)]));

  const commit = (value: Cell) => {
    if (!editing) return;
    const { row, column, added } = editing;
    if (added) setInserted((list) => list.map((r, i) => (i === row ? { ...r, [column]: value } : r)));
    else setEdits((old) => {
      const next = { ...old, [row]: { ...old[row], [column]: value } };
      if (value === original(row, column)) delete next[row][column];
      if (!Object.keys(next[row]).length) delete next[row];
      return next;
    });
    setEditing(undefined);
  };

  const save = () => {
    const changes: RowChange[] = [
      ...[...deleted].map((row) => ({ kind: 'delete' as const, key: keyOf(row) })),
      ...Object.entries(edits).filter(([row]) => !deleted.has(Number(row)))
        .map(([row, values]) => ({ kind: 'update' as const, key: keyOf(Number(row)), values })),
      ...inserted.map((values) => ({ kind: 'insert' as const, values })),
    ];
    const run = () => void api.apply(connectionId, schema, table, changes).then(load, (e) => setError(errorText(e)));
    if (deleted.size) setQuestion({ title: 'Delete rows?', body: `${deleted.size} row(s) will be permanently deleted from ${schema}.${table}.`, action: 'Delete and save', run });
    else run();
  };

  const copy = () => {
    const rows = [...selected].sort((a, b) => a - b).map((r) => visible.map((c) => original(r, c.name) ?? '').join('\t'));
    navigator.clipboard.writeText([visible.map((c) => c.name).join('\t'), ...rows].join('\n')).catch((e) => setError(errorText(e)));
  };

  const cell = (row: number, column: string, value: Cell | undefined, added: boolean, changed: boolean) => {
    const open = editing?.row === row && editing.column === column && editing.added === added;
    return (
      <td key={column} className={changed ? 'changed' : ''} title={open ? undefined : value?.slice(0, 2000)}
        onDoubleClick={() => data.editable && setEditing({ row, column, added })}>
        {open ? (
          <input autoFocus defaultValue={value ?? ''}
            onBlur={(e) => { if (e.target.value !== (value ?? '')) commit(e.target.value); else setEditing(undefined); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { const v = e.currentTarget.value; if (v !== (value ?? '') || value === undefined) commit(v); else setEditing(undefined); }
              else if (e.key === 'Escape') setEditing(undefined);
              else if (e.key === '0' && e.ctrlKey) { e.preventDefault(); commit(null); }
            }} />
        ) : <Value v={value} />}
      </td>
    );
  };

  return (
    <div className="pane">
      <div className="toolbar">
        <strong>{schema}.{table}</strong>
        <select aria-label="Filter column" value={draft.column} onChange={(e) => setDraft({ ...draft, column: e.target.value })}>
          <option value="">Filter by…</option>{names.map((n) => <option key={n}>{n}</option>)}
        </select>
        <select aria-label="Filter operator" value={draft.op} onChange={(e) => setDraft({ ...draft, op: e.target.value as FilterOp })}>
          {OPS.map((o) => <option key={o}>{o}</option>)}
        </select>
        <input aria-label="Filter value" value={draft.value} disabled={draft.op.startsWith('is')} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
        <button disabled={!draft.column} onClick={() => guard(() => { setOffset(0); setFilter({ ...draft }); })}>Apply</button>
        {filter && <button onClick={() => guard(() => { setFilter(undefined); setOffset(0); })}>Clear</button>}
        <details className="menu">
          <summary>Columns</summary>
          <div>{names.map((n) => (
            <label key={n} className="check"><input type="checkbox" checked={!hidden.has(n)}
              onChange={() => setHidden((h) => { const next = new Set(h); if (!next.delete(n)) next.add(n); return next; })} />{n}</label>
          ))}</div>
        </details>
        <button onClick={() => guard(() => void load())}>Refresh</button>
      </div>
      <div className="toolbar">
        {data.editable ? (
          <>
            <button onClick={() => setInserted((l) => [...l, {}])}>Add row</button>
            <button disabled={!selected.size} onClick={() => setDeleted(new Set([...deleted, ...selected]))}>Delete selected</button>
            <button className="primary" disabled={!changeCount} onClick={save}>Save {changeCount || ''}</button>
            <button disabled={!changeCount} onClick={() => guard(() => void load())}>Revert</button>
            <span className="muted">Double-click to edit · Ctrl+0 sets NULL</span>
          </>
        ) : <span className="muted">Read-only: this object has no primary key.</span>}
        <button disabled={!selected.size} onClick={copy}>Copy rows</button>
        <span className="spacer" />
        <button disabled={!offset} onClick={() => guard(() => setOffset(Math.max(0, offset - pageSize)))}>‹ Previous</button>
        <span className="muted">{data.rows.length ? `${offset + 1}–${offset + data.rows.length}` : 'no rows'}</span>
        <button disabled={!data.hasMore} onClick={() => guard(() => setOffset(offset + pageSize))}>Next ›</button>
      </div>
      {error && <pre className="error">{error}</pre>}
      <div className="grid">
        <table>
          <thead><tr>
            <th><input type="checkbox" aria-label="Select all" checked={!!data.rows.length && selected.size === data.rows.length}
              onChange={(e) => setSelected(new Set(e.target.checked ? data.rows.keys() : []))} /></th>
            {visible.map((c) => (
              <th key={c.name} title={c.type}>
                <div onClick={() => guard(() => { setOffset(0); setSort({ column: c.name, descending: sort?.column === c.name && !sort.descending }); })}>
                  {c.primaryKey ? '🔑 ' : ''}{c.name}{sort?.column === c.name ? (sort.descending ? ' ↓' : ' ↑') : ''}<small>{c.type}</small>
                </div>
              </th>
            ))}
          </tr></thead>
          <tbody>
            {data.rows.map((_, r) => (
              <tr key={r} className={deleted.has(r) ? 'deleted' : selected.has(r) ? 'selected' : ''}>
                <td><input type="checkbox" aria-label={`Select row ${r + 1}`} checked={selected.has(r)}
                  onChange={() => setSelected((s) => { const n = new Set(s); if (!n.delete(r)) n.add(r); return n; })} /></td>
                {visible.map((c) => {
                  const changed = !!edits[r] && c.name in edits[r];
                  return cell(r, c.name, changed ? edits[r][c.name] : original(r, c.name), false, changed);
                })}
              </tr>
            ))}
            {inserted.map((values, i) => (
              <tr key={`new-${i}`}>
                <td><button title="Remove new row" onClick={() => setInserted((l) => l.filter((_, j) => j !== i))}>×</button></td>
                {visible.map((c) => cell(i, c.name, values[c.name], true, true))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {question && <Confirm q={question} onClose={() => setQuestion(undefined)} />}
    </div>
  );
}
