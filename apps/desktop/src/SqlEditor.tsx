import { useEffect, useRef, useState } from 'react';
import { format } from 'sql-formatter';
import type { ExecuteResult, ProviderId } from '../../../packages/contracts/src/index';
import { api, errorText } from './api';
import { Grid } from './Grid';
import { Confirm, type Question } from './Modal';
import type { Settings } from './settings';
import { destructive, monaco, schemas } from './sql';

export function SqlEditor({ connectionId, provider, initialSql, settings, dark, active, onRan }:
  { connectionId: string; provider: ProviderId; initialSql: string; settings: Settings; dark: boolean; active: boolean; onRan(): void }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const [result, setResult] = useState<ExecuteResult>();
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [autoCommit, setAutoCommit] = useState(true);
  const [inTransaction, setInTransaction] = useState(false);
  const [tab, setTab] = useState(0);
  const [question, setQuestion] = useState<Question>();
  const [height, setHeight] = useState(260);
  const busy = useRef(false);
  const runner = useRef<() => void>(() => {});

  const loadSchema = () => {
    const uri = editor.current?.getModel()?.uri.toString();
    if (uri) api.completion(connectionId).then((t) => schemas.set(uri, t), () => {});
  };

  const execute = async (sql: string) => {
    busy.current = true; setRunning(true); setError(''); setResult(undefined); setTab(0);
    try {
      const out = await api.execute(connectionId, sql, { maxRows: settings.maxRows, autoCommit, historyLimit: settings.historyLimit });
      setResult(out);
      setInTransaction(out.inTransaction);
      if (/\b(create|alter|drop)\b/i.test(sql)) { loadSchema(); onRan(); }
    } catch (e) { setError(errorText(e)); }
    busy.current = false; setRunning(false);
  };

  /** Runs the selection when there is one, otherwise the whole script. */
  const run = () => {
    const ed = editor.current;
    if (!ed || busy.current) return;
    const selection = ed.getSelection();
    const sql = selection && !selection.isEmpty() ? ed.getModel()!.getValueInRange(selection) : ed.getValue();
    if (!sql.trim()) return;
    const risky = destructive(sql);
    if (risky.length) setQuestion({ title: 'Run destructive statement?', body: risky.join(';\n').slice(0, 1500), action: 'Run', run: () => void execute(sql) });
    else void execute(sql);
  };
  runner.current = run;

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      value: initialSql, language: 'sql', automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false,
    });
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runner.current());
    ed.addCommand(monaco.KeyCode.F5, () => runner.current());
    editor.current = ed;
    loadSchema();
    return () => { schemas.delete(ed.getModel()!.uri.toString()); ed.getModel()?.dispose(); ed.dispose(); };
  }, []);
  useEffect(() => {
    editor.current?.updateOptions({ fontSize: settings.fontSize });
    if (active) monaco.editor.setTheme(dark ? 'vs-dark' : 'vs');
  }, [settings.fontSize, dark, active]);

  const set = result?.results[tab];
  const resize = (start: React.PointerEvent) => {
    const from = start.clientY, initial = height;
    const move = (e: PointerEvent) => setHeight(Math.max(90, Math.min(window.innerHeight - 220, initial + e.clientY - from)));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div className="pane">
      <div className="toolbar">
        <button className="primary" disabled={running} onClick={run} title="Ctrl+Enter or F5">▶ Run</button>
        <button disabled={!running} onClick={() => api.cancel(connectionId).catch((e) => setError(errorText(e)))}>Cancel</button>
        <button onClick={() => {
          try {
            const ed = editor.current!;
            ed.setValue(format(ed.getValue(), { language: provider === 'postgresql' ? 'postgresql' : 'sqlite', keywordCase: 'upper' }));
          } catch (e) { setError(errorText(e)); }
        }}>Format</button>
        <label className="check"><input type="checkbox" checked={autoCommit} onChange={(e) => setAutoCommit(e.target.checked)} />Auto-commit</label>
        {(!autoCommit || inTransaction) && (
          <>
            <button disabled={running || !inTransaction} onClick={() => void execute('COMMIT')}>Commit</button>
            <button disabled={running || !inTransaction} onClick={() => void execute('ROLLBACK')}>Rollback</button>
          </>
        )}
        <span className="spacer" />
        <span className="muted">{running ? 'Running…' : result ? `${result.durationMs} ms` : ''}{inTransaction ? ' · transaction open' : ''}</span>
      </div>
      <div ref={host} style={{ height }} />
      <div className="splitter" onPointerDown={resize} />
      <div className="results">
        {error && <pre className="error">{error}</pre>}
        {result && result.results.length > 1 && (
          <div className="row">{result.results.map((r, i) => <button key={i} className={i === tab ? 'on' : ''} onClick={() => setTab(i)}>{i + 1}: {r.command}</button>)}</div>
        )}
        {set && (set.columns.length
          ? <><Grid columns={set.columns} rows={set.rows} /><p className="muted">{set.rows.length} rows{set.truncated ? ` (limited to ${settings.maxRows}; more exist)` : ''}</p></>
          : <p className="muted">{set.command} completed{set.affected !== null ? `, ${set.affected} rows affected` : ''}.</p>)}
      </div>
      {question && <Confirm q={question} onClose={() => setQuestion(undefined)} />}
    </div>
  );
}
