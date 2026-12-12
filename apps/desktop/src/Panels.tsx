import { useEffect, useState } from 'react';
import type { HistoryEntry, ProviderInfo } from '../../../packages/contracts/src/index';
import { version } from '../../../package.json';
import { api, errorText, type Connection } from './api';
import { Modal } from './Modal';
import type { Settings } from './settings';

export function History({ connections, onReuse, onClose }: { connections: Connection[]; onReuse(e: HistoryEntry): void; onClose(): void }) {
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<HistoryEntry[]>([]);
  const [only, setOnly] = useState('all');
  const [error, setError] = useState('');
  const load = () => api.history(search).then(setItems, (e) => setError(errorText(e)));
  useEffect(() => { void load(); }, [search]);
  const shown = items.filter((i) => only === 'all' || (only === 'favorites' ? i.favorite : i.status === only));
  return (
    <Modal title="Query history" onClose={onClose}>
      <div className="row">
        <input autoFocus placeholder="Search SQL" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="all">All</option><option value="ok">Succeeded</option><option value="error">Failed</option><option value="favorites">Favorites</option>
        </select>
        <button onClick={() => void api.clearHistory().then(load)}>Clear non-favorites</button>
      </div>
      {error && <p className="error">{error}</p>}
      <ul className="history">
        {shown.map((i) => (
          <li key={i.id}>
            <div className="row">
              <button title="Favorite" onClick={() => void api.favorite(i.id, !i.favorite).then(load)}>{i.favorite ? '★' : '☆'}</button>
              <span className={i.status === 'ok' ? 'ok' : 'error'}>{i.status}</span>
              <span className="muted">{i.connectionName} · {new Date(i.startedAt).toLocaleString()} · {i.durationMs} ms</span>
              <span className="spacer" />
              <button disabled={!connections.some((c) => c.id === i.connectionId)} onClick={() => onReuse(i)}>Open in editor</button>
            </div>
            <pre title={i.error ?? undefined}>{i.sql.slice(0, 600)}</pre>
          </li>
        ))}
        {!shown.length && <li className="muted">Nothing to show.</li>}
      </ul>
      <div className="row end"><button onClick={onClose}>Close</button></div>
    </Modal>
  );
}

export function SettingsDialog({ settings, providers, onChange, onClose }:
  { settings: Settings; providers: ProviderInfo[]; onChange(s: Settings): void; onClose(): void }) {
  const number = (label: string, key: 'fontSize' | 'maxRows' | 'pageSize' | 'historyLimit', min: number, max: number) => (
    <label>{label}
      <input type="number" min={min} max={max} defaultValue={settings[key]}
        onBlur={(e) => onChange({ ...settings, [key]: Math.min(max, Math.max(min, Math.round(Number(e.target.value)) || settings[key])) })} />
    </label>
  );
  return (
    <Modal title="Settings" onClose={onClose}>
      <div className="grid2">
        <label>Theme
          <select value={settings.theme} onChange={(e) => onChange({ ...settings, theme: e.target.value as Settings['theme'] })}>
            <option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option>
          </select>
        </label>
        {number('Editor font size', 'fontSize', 10, 28)}
        {number('Maximum rows per query result', 'maxRows', 100, 10000)}
        {number('Data viewer page size', 'pageSize', 25, 1000)}
        {number('History entries kept', 'historyLimit', 0, 100000)}
      </div>
      <h3>Installed providers</h3>
      <ul className="plain">{providers.map((p) => <li key={p.id}><strong>{p.name}</strong> {p.version} <span className={p.installed ? 'ok' : 'error'}>{p.installed ? 'verified' : p.problem}</span></li>)}</ul>
      <p className="muted">Beehive Database Management {version} · CloudPixel</p>
      <div className="row end"><button className="primary" onClick={onClose}>Done</button></div>
    </Modal>
  );
}
