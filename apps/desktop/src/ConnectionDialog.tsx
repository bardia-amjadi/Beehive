import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { CheckCircle2, FolderOpen, PlugZap, Star, XCircle } from 'lucide-react';
import type { ProviderInfo } from '../../../packages/contracts/src/index';
import { api, errorText, type Connection } from './api';
import { Modal } from './Modal';
import { Hex, isFile, PROVIDER_SHORT, Switch } from './ui';

export const COLORS = ['#f2b134', '#5b9dff', '#4cc38a', '#f0647c', '#a78bfa', '#38c5d9'];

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
  const field = (label: string, k: string, placeholder = '', type = 'text', span = '') => (
    <label className={span}>{label}
      <input type={type} value={p[k] ?? ''} placeholder={placeholder}
        onChange={(e) => set(k, type === 'number' ? Number(e.target.value) : e.target.value)} />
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
    <Modal title={initial ? 'Edit connection' : 'New connection'} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void attempt(() => api.save(p, secret), onSaved); }}>
        <div className="modal-body">
          <div className="providers" role="radiogroup" aria-label="Database type">
            {providers.map((x) => (
              <button type="button" role="radio" aria-checked={p.provider === x.id} key={x.id} disabled={!x.installed} onClick={() => setP((old) => ({ ...old, provider: x.id, port: x.id === 'postgresql' ? 5432 : 3306 }))}>
                <Hex color={p.color} filled={p.provider === x.id} size={34}>{PROVIDER_SHORT[x.id]}</Hex>
                <span><strong>{x.name}</strong><small>{x.installed ? x.description : x.problem}</small></span>
              </button>
            ))}
          </div>
          <div className="form">
            {field('Name', 'name', 'Production analytics', 'text', 'half')}
            {field('Folder', 'group', 'Optional', 'text', 'half')}
            {isFile(p.provider) ? (
              <label>{p.provider === 'sqlite' ? 'Database file' : p.provider === 'json' ? 'JSON file' : 'Excel workbook'}
                <span className="joined">
                  <input value={p.file ?? ''} placeholder={p.provider === 'sqlite' ? 'C:\\data\\app.db' : p.provider === 'json' ? 'C:\\data\\export.json' : 'C:\\data\\report.xlsx'} onChange={(e) => set('file', e.target.value)} />
                  <button type="button" onClick={async () => {
                    const filters = p.provider === 'json' ? [{ name: 'JSON', extensions: ['json'] }] : p.provider === 'excel' ? [{ name: 'Excel', extensions: ['xlsx'] }] : undefined;
                    const file = await open({ multiple: false, directory: false, filters });
                    if (typeof file === 'string') set('file', file);
                  }}><FolderOpen size={15} />Browse</button>
                </span>
              </label>
            ) : (
              <>
                {field('Host', 'host', 'localhost', 'text', 'most')}
                {field('Port', 'port', '', 'number', 'least')}
                {field('Database', 'database', p.provider === 'postgresql' ? 'postgres' : 'All databases', 'text', 'half')}
                {field('Timeout (seconds)', 'timeoutSeconds', '15', 'number', 'half')}
                {field('Username', 'username', p.provider === 'postgresql' ? 'postgres' : 'root', 'text', 'half')}
                <label className="half">Password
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
              </>
            )}
            {field('Description', 'description', 'What is this database for?')}
            <div className="appearance">
              <span className="swatches" aria-label="Color">
                {COLORS.map((c) => <button type="button" key={c} aria-label={`Color ${c}`} aria-pressed={p.color === c} style={{ background: c }} onClick={() => set('color', c)} />)}
              </span>
              <span className="spacer" />
              <Star size={15} className={p.favorite ? 'starred' : 'muted'} />
              <Switch label="Favorite" checked={!!p.favorite} onChange={(v) => set('favorite', v)} />
            </div>
          </div>
          {status && <p className={`notice ${status.ok ? 'good' : 'bad'}`}>{status.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}{status.text}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" disabled={busy} onClick={() => void attempt(() => api.test(p, secret), () => setStatus({ ok: true, text: 'Connection succeeded.' }))}>
            <PlugZap size={15} />{busy ? 'Working…' : 'Test connection'}
          </button>
          <span className="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy}>Save connection</button>
        </div>
      </form>
    </Modal>
  );
}
