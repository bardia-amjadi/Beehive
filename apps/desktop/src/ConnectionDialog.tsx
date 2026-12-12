import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import type { ProviderInfo } from '../../../packages/contracts/src/index';
import { api, errorText, type Connection } from './api';
import { Modal } from './Modal';

const COLORS = ['#e8a317', '#3b82f6', '#22a06b', '#d9485f', '#8b5cf6', '#64748b'];

export function ConnectionDialog({ initial, providers, onClose, onSaved }:
  { initial?: Connection; providers: ProviderInfo[]; onClose(): void; onSaved(): void }) {
  const [p, setP] = useState<Record<string, any>>(initial ?? {
    provider: providers.find((x) => x.installed)?.id ?? 'sqlite', name: '', group: '', color: COLORS[0],
    description: '', favorite: false, host: 'localhost', port: 5432, database: '', username: '', ssl: 'disable', timeoutSeconds: 15,
  });
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: unknown) => setP((old) => ({ ...old, [k]: v }));
  const field = (label: string, k: string, type = 'text') => (
    <label>{label}
      <input type={type} value={p[k] ?? ''} onChange={(e) => set(k, type === 'number' ? Number(e.target.value) : e.target.value)} />
    </label>
  );
  const attempt = async (work: () => Promise<unknown>, done: () => void) => {
    setBusy(true); setStatus(undefined);
    try { await work(); done(); } catch (e) { setStatus({ ok: false, text: errorText(e) }); }
    setBusy(false);
  };
  // An untouched password field means "keep the stored one".
  const secret = password || undefined;

  return (
    <Modal title={initial ? 'Edit connection' : 'New connection'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void attempt(() => api.save(p, secret), onSaved); }}>
        <div className="grid2">
          <label>Database
            <select value={p.provider} onChange={(e) => set('provider', e.target.value)}>
              {providers.map((x) => <option key={x.id} value={x.id} disabled={!x.installed}>{x.name}</option>)}
            </select>
          </label>
          {field('Name', 'name')}
          {p.provider === 'sqlite' ? (
            <label className="wide">Database file
              <span className="row">
                <input value={p.file ?? ''} onChange={(e) => set('file', e.target.value)} />
                <button type="button" onClick={async () => {
                  const file = await open({ multiple: false, directory: false });
                  if (typeof file === 'string') set('file', file);
                }}>Browse…</button>
              </span>
            </label>
          ) : (
            <>
              {field('Host', 'host')}{field('Port', 'port', 'number')}
              {field('Database', 'database')}{field('Username', 'username')}
              <label>Password
                <input type="password" autoComplete="off" value={password} placeholder={initial ? 'Stored password unchanged' : ''}
                  onChange={(e) => setPassword(e.target.value)} />
              </label>
              <label>SSL/TLS
                <select value={p.ssl} onChange={(e) => set('ssl', e.target.value)}>
                  <option value="disable">Disabled</option>
                  <option value="require">Encrypt, do not verify certificate</option>
                  <option value="verify-full">Encrypt and verify certificate</option>
                </select>
              </label>
              {field('Timeout (seconds)', 'timeoutSeconds', 'number')}
            </>
          )}
          {field('Folder', 'group')}
          <label>Color
            <span className="row">
              {COLORS.map((c) => <button type="button" key={c} aria-label={`Color ${c}`} className={`swatch ${p.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => set('color', c)} />)}
            </span>
          </label>
          <label className="wide">Description<input value={p.description ?? ''} onChange={(e) => set('description', e.target.value)} /></label>
          <label className="check"><input type="checkbox" checked={!!p.favorite} onChange={(e) => set('favorite', e.target.checked)} />Favorite</label>
        </div>
        {status && <p className={status.ok ? 'ok' : 'error'}>{status.text}</p>}
        <div className="row end">
          <button type="button" disabled={busy} onClick={() => void attempt(() => api.test(p, secret), () => setStatus({ ok: true, text: 'Connection succeeded.' }))}>Test connection</button>
          <span className="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy}>Save</button>
        </div>
      </form>
    </Modal>
  );
}
