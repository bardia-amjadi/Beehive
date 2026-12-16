import { useEffect, useRef, useState } from 'react';
import { Ban, Check, CheckCircle2, Network, Play, Terminal, Undo2, WandSparkles, Download } from 'lucide-react';
import { ExportDialog } from './Transfer';
import { format } from 'sql-formatter';
import { family, type ExecuteResult, type ProviderId } from '../../../packages/contracts/src/index';
import { api, errorText } from './api';
import { Grid } from './Grid';
import { Empty, Switch } from './ui';
import { Confirm, type Question } from './Modal';
import type { Settings } from './settings';
import { destructive, monaco, schemas } from './sql';
import { Plan } from './Plan';
import type { PlanNode } from '../../../packages/contracts/src/index';
import { isReadOnlySql } from '../../../packages/database-core/src/safety';

export function SqlEditor({ connectionId, provider, production, locked, initialSql, settings, dark, active, onRan }:
  { connectionId: string; production: boolean; locked: boolean; provider: ProviderId; initialSql: string; settings: Settings; dark: boolean; active: boolean; onRan(): void }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const [result, setResult] = useState<ExecuteResult>();
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [autoCommit, setAutoCommit] = useState(true);
  const [inTransaction, setInTransaction] = useState(false);
  const [tab, setTab] = useState(0);
  const [question, setQuestion] = useState<Question>();
  const [height, setHeight] = useState(() => Math.max(220, Math.round(window.innerHeight * 0.42)));
  const [plan, setPlan] = useState<PlanNode>();
  const busy = useRef(false);
  // The editor's key bindings are registered once, so they read this through a ref.
  const isProduction = useRef(production);
  // A locked connection refuses the change anyway, so there is nothing to confirm.
  isProduction.current = production && !locked;
  const runner = useRef<() => void>(() => {});

  /** Names first, so suggestions work at once; types and foreign keys follow. */
  const loadSchema = async () => {
    const uri = editor.current?.getModel()?.uri.toString();
    if (!uri) return;
    const entry = schemas.get(uri) ?? { provider, tables: [], history: [] };
    schemas.set(uri, entry);
    void loadHistory();
    try {
      const listed = await api.completion(connectionId);
      entry.tables = listed.map((t) => ({ schema: t.schema, name: t.name, columns: t.columns.map((name) => ({ name })) }));
      for (const schema of [...new Set(listed.map((t) => t.schema))].slice(0, 5)) {
        const { tables } = await api.diagram(connectionId, schema);
        for (const detail of tables) {
          const target = entry.tables.find((t) => t.schema === schema && t.name === detail.name);
          if (target) Object.assign(target, { columns: detail.columns.map((c) => ({ name: c.name, type: c.type, primaryKey: !!c.primaryKey })), foreignKeys: detail.foreignKeys });
        }
      }
    } catch { /* suggestions are a convenience; running queries reports real errors */ }
  };
  const loadHistory = () => api.history('').then((list) => {
    const entry = schemas.get(editor.current?.getModel()?.uri.toString() ?? '');
    if (entry) entry.history = [...new Set(list.filter((h) => h.connectionId === connectionId && h.status === 'ok').map((h) => h.sql))];
  }, () => {});

  const execute = async (sql: string) => {
    busy.current = true; setRunning(true); setError(''); setResult(undefined); setPlan(undefined); setTab(0);
    try {
      const out = await api.execute(connectionId, sql, { maxRows: settings.maxRows, autoCommit, historyLimit: settings.historyLimit });
      setResult(out);
      setInTransaction(out.inTransaction);
      if (/\b(create|alter|drop)\b/i.test(sql)) { void loadSchema(); onRan(); }
      else void loadHistory();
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
    if (isProduction.current && !isReadOnlySql(sql)) setQuestion({ title: 'Change a production database?', body: sql.slice(0, 1500), action: 'Run on production', run: () => void execute(sql) });
    else if (risky.length) setQuestion({ title: 'Run destructive statement?', body: risky.join(';\n').slice(0, 1500), action: 'Run', run: () => void execute(sql) });
    else void execute(sql);
  };
  runner.current = run;

  const explain = async () => {
    const ed = editor.current!;
    const selection = ed.getSelection();
    const sql = selection && !selection.isEmpty() ? ed.getModel()!.getValueInRange(selection) : ed.getValue();
    if (!sql.trim() || busy.current) return;
    busy.current = true; setRunning(true); setError(''); setResult(undefined); setPlan(undefined);
    try { setPlan(await api.plan(connectionId, sql)); }
    catch (e) { setError(errorText(e)); }
    busy.current = false; setRunning(false);
  };

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      value: initialSql, language: 'sql', automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false,
      theme: dark ? 'beehive-dark' : 'beehive-light', fontFamily: "'IBM Plex Mono', Consolas, monospace", fontSize: settings.fontSize,
      lineHeight: 1.7, padding: { top: 12 }, renderLineHighlight: 'all', overviewRulerLanes: 0, fixedOverflowWidgets: true,
      guides: { indentation: false },
      wordBasedSuggestions: 'off', inlineSuggest: { enabled: true }, suggestSelection: 'first', acceptSuggestionOnEnter: 'smart',
    });
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runner.current());
    ed.addCommand(monaco.KeyCode.F5, () => runner.current());
    // Character widths are measured once, so measure again after the web font arrives.
    void document.fonts.ready.then(() => monaco.editor.remeasureFonts());
    editor.current = ed;
    void loadSchema();
    return () => { schemas.delete(ed.getModel()!.uri.toString()); ed.getModel()?.dispose(); ed.dispose(); };
  }, []);
  useEffect(() => {
    editor.current?.updateOptions({ fontSize: settings.fontSize });
    if (active) monaco.editor.setTheme(dark ? 'beehive-dark' : 'beehive-light');
  }, [settings.fontSize, dark, active]);

  const [exporting, setExporting] = useState(false);
  const set = result?.results[tab];
  const resize = (start: React.PointerEvent) => {
    const from = start.clientY, initial = height;
    const move = (e: PointerEvent) => setHeight(Math.max(90, Math.min(window.innerHeight - 220, initial + e.clientY - from)));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div className="pane editor-pane">
      <div className="toolbar">
        <button className="primary" disabled={running} onClick={run} title="Ctrl+Enter or F5"><Play size={14} />Run<kbd>Ctrl ↵</kbd></button>
        <button disabled={running} onClick={() => void explain()} title="Show how the database will run this, without running it"><Network size={14} />Explain</button>
        <button disabled={!running} onClick={() => api.cancel(connectionId).catch((e) => setError(errorText(e)))}><Ban size={14} />Cancel</button>
        <button className="quiet" onClick={() => {
          try {
            const ed = editor.current!;
            ed.setValue(format(ed.getValue(), { language: ['json', 'excel', 'csv', 'parquet', 'redis'].includes(family(provider)) ? 'sqlite' : provider === 'sqlserver' ? 'tsql' : provider === 'cockroachdb' || provider === 'redshift' ? 'postgresql' : provider === 'tidb' ? 'mysql' : provider as 'sqlite', keywordCase: 'upper' }));
            ed.focus(); // keep Ctrl+Enter working
          } catch (e) { setError(errorText(e)); }
        }}><WandSparkles size={14} />Format</button>
        <span className="divider" />
        <Switch label="Auto-commit" checked={autoCommit} onChange={setAutoCommit} />
        {(!autoCommit || inTransaction) && (
          <>
            <button disabled={running || !inTransaction} onClick={() => void execute('COMMIT')}><Check size={14} />Commit</button>
            <button disabled={running || !inTransaction} onClick={() => void execute('ROLLBACK')}><Undo2 size={14} />Rollback</button>
          </>
        )}
        <span className="spacer" />
        {inTransaction && <span className="badge warn">Transaction open</span>}
      </div>
      <div ref={host} style={{ height }} />
      <div className="splitter" onPointerDown={resize} />
      <div className="results">
        <div className="results-head">
          {result?.results.map((r, i) => <button key={i} aria-selected={i === tab} onClick={() => setTab(i)}>{r.command || 'Result'} {result.results.length > 1 ? i + 1 : ''}</button>)}
          {!result && <span className="muted">{plan ? 'Query plan (estimated, not run)' : 'Results'}</span>}
          <span className="spacer" />
          {set?.columns.length ? <span className="muted">{set.rows.length} rows{set.truncated ? `, limited to ${settings.maxRows}` : ''}</span> : null}
          {result && <span className="badge">{result.durationMs} ms</span>}
          {set?.columns.length ? <button onClick={() => setExporting(true)}><Download size={13} />Export</button> : null}
        </div>
        {running && <div className="progress" role="progressbar" aria-label="Running query" />}
        {error && <pre className="notice bad">{error}</pre>}
        {plan && <Plan root={plan} />}
        {!running && !error && !result && !plan && <Empty icon={Terminal} title="Run a query to see results">Select part of the script to run only that part.</Empty>}
        {set && (set.columns.length
          ? <Grid key={`${result!.durationMs}-${tab}`} columns={set.columns} rows={set.rows} />
          : <Empty icon={CheckCircle2} title={`${set.command} completed`}>{set.affected !== null && `${set.affected} rows affected`}</Empty>)}
      </div>
      {exporting && set && <ExportDialog source={{ kind: 'rows', name: 'result', columns: set.columns, rows: set.rows, truncated: set.truncated }} onClose={() => setExporting(false)} />}
      {question && <Confirm q={question} onClose={() => setQuestion(undefined)} />}
    </div>
  );
}
