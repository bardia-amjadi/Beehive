import { useEffect, useRef, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { CheckCircle2, Download, FileUp, Upload } from 'lucide-react';
import type { BrowseRequest, Cell, ColumnInfo, ExportFormat, ImportOptions, ImportPreview } from '../../../packages/contracts/src/index';
import { api, errorText } from './api';
import { Modal } from './Modal';
import { Value } from './Grid';

const FORMATS: { id: ExportFormat; name: string; note: string }[] = [
  { id: 'csv', name: 'CSV', note: 'Spreadsheets and most tools' },
  { id: 'json', name: 'JSON', note: 'Array of objects' },
  { id: 'xlsx', name: 'Excel', note: 'Up to about a million rows' },
  { id: 'sql', name: 'SQL', note: 'INSERT statements' },
  { id: 'xml', name: 'XML', note: 'One element per row' },
];

/** Runs one job, polling its row count until it finishes. */
export function useJob() {
  const [job, setJob] = useState<{ id: string; rows: number }>();
  const current = useRef<string | undefined>(undefined);
  useEffect(() => () => { if (current.current) void api.cancelTransfer(current.current); }, []);
  const run = async <T,>(work: (jobId: string) => Promise<T>) => {
    const id = crypto.randomUUID();
    current.current = id;
    setJob({ id, rows: 0 });
    const poll = setInterval(() => void api.transferStatus(id).then((s) => { if (s && current.current === id) setJob({ id, rows: s.rows }); }), 250);
    try { return await work(id); }
    finally { clearInterval(poll); current.current = undefined; setJob(undefined); }
  };
  return { job, run, cancel: () => { if (current.current) void api.cancelTransfer(current.current); } };
}

export type ExportSource =
  | { kind: 'table'; connectionId: string; schema: string; table: string; sort?: BrowseRequest['sort']; filter?: BrowseRequest['filter'] }
  | { kind: 'rows'; name: string; columns: string[]; rows: Cell[][]; truncated: boolean };

export function ExportDialog({ source, onClose }: { source: ExportSource; onClose(): void }) {
  const [format, setFormat] = useState<ExportFormat>('csv');
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ rows: number; path: string }>();
  const { job, run, cancel } = useJob();
  const name = source.kind === 'table' ? source.table : source.name;
  const formats = source.kind === 'table' ? FORMATS : FORMATS.filter((f) => f.id !== 'sql');

  const start = async () => {
    setError(''); setDone(undefined);
    try {
      const path = await save({ defaultPath: `${name}.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
      if (!path) return;
      const result = await run((jobId) => source.kind === 'table'
        ? api.exportTable(source.connectionId, { jobId, path, format, schema: source.schema, table: source.table, sort: source.sort, filter: source.filter })
        : api.exportRows(path, format, source.columns, source.rows));
      setDone({ rows: result.rows, path });
    } catch (e) { setError(errorText(e)); }
  };

  return (
    <Modal title={`Export ${name}`} onClose={onClose} wide>
      <div className="modal-body">
        <div className="formats" role="radiogroup" aria-label="File format">
          {formats.map((f) => (
            <button key={f.id} role="radio" aria-checked={format === f.id} disabled={!!job} onClick={() => { setFormat(f.id); setDone(undefined); }}>
              <strong>{f.name}</strong><small>{f.note}</small>
            </button>
          ))}
        </div>
        <p className="muted explain">
          {source.kind === 'table'
            ? source.filter ? 'Exports every row that matches the current filter.' : 'Exports every row in the table.'
            : source.truncated ? `Exports only the ${source.rows.length} rows shown. The result was cut off at the row limit.` : `Exports the ${source.rows.length} rows shown.`}
        </p>
        {job && <><div className="progress" role="progressbar" aria-label="Exporting" /><p role="status">{job.rows.toLocaleString()} rows written</p></>}
        {error && <pre className="notice bad">{error}</pre>}
        {done && <div className="notice good" role="status"><CheckCircle2 size={15} />Saved {done.rows.toLocaleString()} rows to {done.path}</div>}
      </div>
      <div className="modal-foot">
        <span className="spacer" />
        {job && source.kind === 'table' ? <button onClick={cancel}>Cancel export</button> : <button onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>}
        <button className="primary" disabled={!!job} onClick={() => void start()}><Download size={14} />Choose file and export</button>
      </div>
    </Modal>
  );
}

const automatic = (targets: ColumnInfo[], sources: string[]) => Object.fromEntries(targets.flatMap((c) => {
  const i = sources.findIndex((s) => s.trim().toLowerCase() === c.name.toLowerCase());
  return i < 0 ? [] : [[c.name, i]];
}));

export function ImportDialog({ connectionId, schema, table, columns, onClose, onImported }: {
  connectionId: string; schema: string; table: string; columns: ColumnInfo[]; onClose(): void; onImported(): void;
}) {
  const [path, setPath] = useState('');
  const [options, setOptions] = useState<ImportOptions>({ header: true, delimiter: ',' });
  const [preview, setPreview] = useState<ImportPreview>();
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [emptyAsNull, setEmptyAsNull] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<number>();
  const { job, run, cancel } = useJob();
  const extension = path.split('.').pop()?.toLowerCase() ?? '';

  const read = async (file: string, next: ImportOptions) => {
    setError(''); setDone(undefined); setPreview(undefined); setOptions(next); setPath(file);
    try {
      const p = await api.previewImport(file, next);
      setPreview(p);
      setMapping(automatic(columns, p.columns));
    } catch (e) { setError(errorText(e)); }
  };
  const choose = async () => {
    try {
      const file = await open({ multiple: false, directory: false, filters: [{ name: 'Data files', extensions: ['csv', 'tsv', 'txt', 'json', 'xlsx'] }] });
      if (file) await read(file, { header: true, delimiter: file.toLowerCase().endsWith('.tsv') ? '\t' : ',' });
    } catch (e) { setError(errorText(e)); }
  };
  const start = async () => {
    setError('');
    try {
      const result = await run((jobId) => api.importTable(connectionId, { jobId, path, options, schema, table, mapping, emptyAsNull }));
      setDone(result.rows);
      onImported();
    } catch (e) { setError(errorText(e)); }
  };

  const mapped = Object.keys(mapping).length;
  const missing = columns.filter((c) => !c.nullable && c.defaultValue === null && !c.primaryKey && !(c.name in mapping)).map((c) => c.name);

  return (
    <Modal title={`Import into ${table}`} onClose={onClose} wide>
      <div className="modal-body">
        <div className="filepick">
          <button disabled={!!job} onClick={() => void choose()}><FileUp size={14} />{path ? 'Choose another file' : 'Choose file'}</button>
          <span className="muted">{path ? path.split(/[\\/]/).pop() : 'CSV, TSV, JSON or Excel'}</span>
        </div>
        {path && ['csv', 'tsv', 'txt', 'xlsx'].includes(extension) && (
          <div className="import-options">
            {extension !== 'xlsx' && (
              <label>Delimiter
                <select value={options.delimiter} disabled={!!job} onChange={(e) => void read(path, { ...options, delimiter: e.target.value })}>
                  <option value=",">Comma</option><option value=";">Semicolon</option><option value={'\t'}>Tab</option><option value="|">Pipe</option>
                </select>
              </label>
            )}
            {!!preview?.sheets.length && (
              <label>Sheet
                <select value={options.sheet ?? preview.sheets[0]} disabled={!!job} onChange={(e) => void read(path, { ...options, sheet: e.target.value })}>
                  {preview.sheets.map((s) => <option key={s}>{s}</option>)}
                </select>
              </label>
            )}
            <label className="switch"><input type="checkbox" checked={options.header} disabled={!!job} onChange={(e) => void read(path, { ...options, header: e.target.checked })} /><i />First row is a header</label>
          </div>
        )}
        {preview && (
          <>
            <div className="grid sample">
              <table>
                <thead><tr>{preview.columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
                <tbody>{preview.rows.slice(0, 5).map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}><Value v={v} /></td>)}</tr>)}</tbody>
              </table>
            </div>
            <div className="mapping">
              {columns.map((c) => (
                <label key={c.name}>
                  <span>{c.name}<small>{c.type}</small></span>
                  <select value={mapping[c.name] ?? ''} disabled={!!job} onChange={(e) => setMapping((m) => {
                    const next = { ...m };
                    if (e.target.value === '') delete next[c.name]; else next[c.name] = Number(e.target.value);
                    return next;
                  })}>
                    <option value="">Skip (use default)</option>
                    {preview.columns.map((s, i) => <option key={i} value={i}>{s}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <label className="switch"><input type="checkbox" checked={emptyAsNull} disabled={!!job} onChange={(e) => setEmptyAsNull(e.target.checked)} /><i />Treat empty text as NULL</label>
            {!!missing.length && <p className="muted">Required and not mapped: {missing.join(', ')}</p>}
          </>
        )}
        {job && <><div className="progress" role="progressbar" aria-label="Importing" /><p role="status">{job.rows.toLocaleString()} rows inserted</p></>}
        {error && <pre className="notice bad">{error}</pre>}
        {done !== undefined && <div className="notice good" role="status"><CheckCircle2 size={15} />Imported {done.toLocaleString()} rows into {schema}.{table}</div>}
      </div>
      <div className="modal-foot">
        <span className="muted">One failed row undoes the whole import.</span>
        <span className="spacer" />
        {job ? <button onClick={cancel}>Cancel import</button> : <button onClick={onClose}>{done !== undefined ? 'Close' : 'Cancel'}</button>}
        <button className="primary" disabled={!!job || !preview || !mapped || !!missing.length || done !== undefined} onClick={() => void start()}><Upload size={14} />Import rows</button>
      </div>
    </Modal>
  );
}
