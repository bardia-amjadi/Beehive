import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown, ArrowUp, Download, Upload, ChevronLeft, ChevronRight, Columns3, Copy, Filter, KeyRound, Lock, PanelRight, Plus, RefreshCw, Save, Table2, Trash2, Undo2, X,
} from 'lucide-react';
import type { BrowseRequest, BrowseResult, Cell, FilterOp, RowChange } from '../../../packages/contracts/src/index';
import { api, errorText } from './api';
import { Inspector, kindOf, Value } from './Grid';
import { IconButton, Menu } from './ui';
import { Confirm, type Question } from './Modal';
import { ExportDialog, ImportDialog } from './Transfer';

const OPS: FilterOp[] = ['contains', '=', '<>', '<', '>', 'is null', 'is not null'];
type Edits = Record<number, Record<string, Cell>>;

export function DataViewer({ connectionId, schema, table, pageSize, onSaved, production }: { production?: boolean; connectionId: string; schema: string; table: string; pageSize: number; onSaved?(): void }) {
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
  const [picked, setPicked] = useState<number>();
  const [inspect, setInspect] = useState(false);
  const [transfer, setTransfer] = useState<'import' | 'export'>();

  const changeCount = Object.keys(edits).length + inserted.length + deleted.size;

  const load = useCallback(async () => {
    setError('');
    setEdits({}); setInserted([]); setDeleted(new Set()); setSelected(new Set()); setEditing(undefined); setPicked(undefined);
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
  const keyOf = (row: number): Record<string, Cell> => data.rowKey ? { [data.rowKey]: data.rowKeys![row] } : Object.fromEntries(data.columns.filter((c) => c.primaryKey).map((c) => [c.name, original(row, c.name)]));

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

  const kinds: Record<string, string> = Object.fromEntries(names.map((n, i) => [n, kindOf(data.rows.slice(0, 50).map((r) => r[i]))]));

  const save = () => {
    const changes: RowChange[] = [
      ...[...deleted].map((row) => ({ kind: 'delete' as const, key: keyOf(row) })),
      ...Object.entries(edits).filter(([row]) => !deleted.has(Number(row)))
        .map(([row, values]) => ({ kind: 'update' as const, key: keyOf(Number(row)), values })),
      ...inserted.map((values) => ({ kind: 'insert' as const, values })),
    ];
    const run = () => void api.apply(connectionId, schema, table, changes).then(load, (e) => setError(errorText(e)));
    if (production && !deleted.size) setQuestion({ title: 'Change a production database?', body: `${changes.length} change(s) to ${schema}.${table}.`, action: 'Save to production', run });
    else if (deleted.size) setQuestion({ title: 'Delete rows?', body: `${deleted.size} row(s) will be permanently deleted from ${schema}.${table}.`, action: 'Delete and save', run });
    else run();
  };

  const copy = () => {
    const rows = [...selected].sort((a, b) => a - b).map((r) => visible.map((c) => original(r, c.name) ?? '').join('\t'));
    navigator.clipboard.writeText([visible.map((c) => c.name).join('\t'), ...rows].join('\n')).catch((e) => setError(errorText(e)));
  };

  const cell = (row: number, column: string, value: Cell | undefined, added: boolean, changed: boolean) => {
    const open = editing?.row === row && editing.column === column && editing.added === added;
    return (
      <td key={column} className={`${kinds[column]} ${changed ? 'changed' : ''}`}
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

  const toggle = <T,>(set: Set<T>, value: T) => { const next = new Set(set); if (!next.delete(value)) next.add(value); return next; };

  return (
    <div className="pane">
      <div className="toolbar">
        <span className="title"><Table2 size={16} /><span className="muted">{schema} /</span><strong>{table}</strong></span>
        {!data.editable && <span className="badge"><Lock size={12} />Read-only, no primary key</span>}
        <span className="spacer" />
        <form className="filter" onSubmit={(e) => { e.preventDefault(); if (draft.column) guard(() => { setOffset(0); setFilter({ ...draft }); }); }}>
          <Filter size={14} />
          <select aria-label="Filter column" value={draft.column} onChange={(e) => setDraft({ ...draft, column: e.target.value })}>
            <option value="">Column</option>{names.map((n) => <option key={n}>{n}</option>)}
          </select>
          <select aria-label="Filter operator" value={draft.op} onChange={(e) => setDraft({ ...draft, op: e.target.value as FilterOp })}>
            {OPS.map((o) => <option key={o}>{o}</option>)}
          </select>
          <input aria-label="Filter value" placeholder="Value" value={draft.value} disabled={draft.op.startsWith('is')} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
          <button disabled={!draft.column}>Apply</button>
          {filter && <IconButton icon={X} label="Clear filter" onClick={() => guard(() => { setFilter(undefined); setOffset(0); })} />}
        </form>
        {data.editable && <button onClick={() => guard(() => setTransfer('import'))}><Upload size={14} />Import</button>}
        <button onClick={() => setTransfer('export')}><Download size={14} />Export</button>
        <Menu label="Choose columns" icon={Columns3}>
          {names.map((n) => <label key={n}><input type="checkbox" checked={!hidden.has(n)} onChange={() => setHidden((h) => toggle(h, n))} />{n}</label>)}
        </Menu>
        <IconButton icon={PanelRight} label="Show record details" active={inspect} onClick={() => setInspect(!inspect)} />
        <IconButton icon={RefreshCw} label="Refresh" onClick={() => guard(() => void load())} />
      </div>
      {error && <pre className="notice bad">{error}</pre>}
      <div className="with-inspector">
        <div className="grid">
          <table>
            <thead><tr>
              <th className="gutter"><input type="checkbox" aria-label="Select all" checked={!!data.rows.length && selected.size === data.rows.length}
                onChange={(e) => setSelected(new Set(e.target.checked ? data.rows.keys() : []))} /></th>
              {visible.map((c) => (
                <th key={c.name} className={kinds[c.name]} aria-sort={sort?.column === c.name ? (sort.descending ? 'descending' : 'ascending') : undefined}>
                  <div onClick={() => guard(() => { setOffset(0); setSort({ column: c.name, descending: sort?.column === c.name && !sort.descending }); })}>
                    <span>{!!c.primaryKey && <KeyRound size={12} className="key" />}{c.name}
                      {sort?.column === c.name && (sort.descending ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}</span>
                    <small>{c.type}</small>
                  </div>
                </th>
              ))}
            </tr></thead>
            <tbody>
              {data.rows.map((_, r) => (
                <tr key={r} className={deleted.has(r) ? 'deleted' : ''} aria-selected={selected.has(r) || picked === r} onClick={() => setPicked(r)}>
                  <td className="gutter"><label><input type="checkbox" aria-label={`Select row ${offset + r + 1}`} checked={selected.has(r)}
                    onChange={() => setSelected((s) => toggle(s, r))} /><span>{offset + r + 1}</span></label></td>
                  {visible.map((c) => {
                    const changed = !!edits[r] && c.name in edits[r];
                    return cell(r, c.name, changed ? edits[r][c.name] : original(r, c.name), false, changed);
                  })}
                </tr>
              ))}
              {inserted.map((values, i) => (
                <tr key={`new-${i}`} className="added">
                  <td className="gutter"><IconButton icon={X} label="Remove new row" onClick={() => setInserted((l) => l.filter((_, j) => j !== i))} /></td>
                  {visible.map((c) => cell(i, c.name, values[c.name], true, false))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {inspect && picked !== undefined && data.rows[picked] &&
          <Inspector columns={names} row={names.map((n) => (edits[picked] && n in edits[picked] ? edits[picked][n] : original(picked, n)))} onClose={() => setInspect(false)} />}
      </div>
      <div className="toolbar bottom">
        {data.editable && (
          <>
            <button onClick={() => setInserted((l) => [...l, {}])}><Plus size={14} />Add row</button>
            <button disabled={!selected.size} onClick={() => setDeleted(new Set([...deleted, ...selected]))}><Trash2 size={14} />Delete</button>
          </>
        )}
        <button disabled={!selected.size} onClick={copy}><Copy size={14} />Copy</button>
        {changeCount > 0 ? (
          <span className="pending">
            <span className="badge warn">{changeCount} unsaved</span>
            <button className="primary" onClick={save}><Save size={14} />Save changes</button>
            <button onClick={() => guard(() => void load())}><Undo2 size={14} />Revert</button>
          </span>
        ) : data.editable && <span className="muted">Double-click a cell to edit. Ctrl+0 sets NULL.</span>}
        <span className="spacer" />
        <span className="muted">{data.rows.length ? `Rows ${offset + 1}–${offset + data.rows.length}` : 'No rows'}</span>
        <IconButton icon={ChevronLeft} label="Previous page" disabled={!offset} onClick={() => guard(() => setOffset(Math.max(0, offset - pageSize)))} />
        <IconButton icon={ChevronRight} label="Next page" disabled={!data.hasMore} onClick={() => guard(() => setOffset(offset + pageSize))} />
      </div>
      {transfer === 'export' && <ExportDialog source={{ kind: 'table', connectionId, schema, table, sort, filter }} onClose={() => setTransfer(undefined)} />}
      {transfer === 'import' && <ImportDialog connectionId={connectionId} schema={schema} table={table} columns={data.columns}
        onClose={() => setTransfer(undefined)} onImported={() => void load()} />}
      {question && <Confirm q={question} onClose={() => setQuestion(undefined)} />}
    </div>
  );
}
