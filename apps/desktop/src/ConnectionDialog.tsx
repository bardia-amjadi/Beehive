import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { CheckCircle2, FolderOpen, PlugZap, Star, XCircle } from 'lucide-react';
import { DEFAULT_DATABASE, DEFAULT_PORT, DEFAULT_USER, type ProviderId, type ProviderInfo } from '../../../packages/contracts/src/index';
import { api, errorText, type Connection } from './api';
import { Modal } from './Modal';
import { Hex, isFile, PROVIDER_SHORT, Switch } from './ui';

const FILE_KIND: Partial<Record<ProviderId, { label: string; example: string; filters?: { name: string; extensions: string[] }[] }>> = {
  sqlite: { label: 'Database file', example: 'C:\\data\\app.db' },
  json: { label: 'JSON file', example: 'C:\\data\\export.json', filters: [{ name: 'JSON', extensions: ['json'] }] },
  excel: { label: 'Excel workbook', example: 'C:\\data\\report.xlsx', filters: [{ name: 'Excel', extensions: ['xlsx'] }] },
  parquet: { label: 'Parquet file', example: 'C:\\data\\events.parquet', filters: [{ name: 'Parquet', extensions: ['parquet'] }] },
  csv: { label: 'CSV or TSV file', example: 'C:\\data\\customers.csv', filters: [{ name: 'Delimited text', extensions: ['csv', 'tsv', 'txt'] }] },
};
export const COLORS = ['#f2b134', '#5b9dff', '#4cc38a', '#f0647c', '#a78bfa', '#38c5d9'];

export function ConnectionDialog({ initial, providers, onClose, onSaved }:
  { initial?: Connection; providers: ProviderInfo[]; onClose(): void; onSaved(): void }) {
  const [p, setP] = useState<Record<string, any>>(initial ?? {
    provider: providers.find((x) => x.installed)?.id ?? 'sqlite', name: '', group: '', color: COLORS[0],
    description: '', favorite: false, host: 'localhost', port: 5432, database: '', username: '', ssl: 'disable', timeoutSeconds: 15,
  });
  const [password, setPassword] = useState('');
  const [sshSecret, setSshSecret] = useState('');
  const [hostKey, setHostKey] = useState<string>();
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: unknown) => setP((old) => ({ ...old, [k]: v }));
  const field = (label: string, k: string, placeholder = '', type = 'text', span = '') => (
    <label className={span}>{label}
      <input type={type} value={p[k] ?? ''} placeholder={placeholder}
        onChange={(e) => set(k, type === 'number' ? Number(e.target.value) : e.target.value)} />
    </label>
  );
  const filePicker = (label: string, k: string, placeholder: string) => (
    <label>{label}
      <span className="joined">
        <input value={p[k] ?? ''} placeholder={placeholder} onChange={(e) => set(k, e.target.value || undefined)} />
        <button type="button" onClick={async () => { const file = await open({ multiple: false, directory: false }); if (typeof file === 'string') set(k, file); }}><FolderOpen size={15} />Browse</button>
      </span>
    </label>
  );
  const attempt = async (work: () => Promise<unknown>, done: () => void) => {
    setBusy(true); setStatus(undefined); setHostKey(undefined);
    try { await work(); done(); } catch (e) {
      setStatus({ ok: false, text: errorText(e) });
      if ((e as { code?: string }).code === 'SSH_HOST_UNKNOWN') setHostKey(/SHA256:\S+/.exec(errorText(e))?.[0]);
    }
    setBusy(false);
  };
  // An untouched password field means "keep the stored one".
  const secret = password || undefined;

  return (
    <Modal title={initial ? 'Edit connection' : 'New connection'} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void attempt(() => api.save(p, secret, sshSecret || undefined), onSaved); }}>
        <div className="modal-body">
          <div className="providers" role="radiogroup" aria-label="Database type">
            {providers.map((x) => (
              <button type="button" role="radio" aria-checked={p.provider === x.id} key={x.id} disabled={!x.installed} onClick={() => setP((old) => ({ ...old, provider: x.id, port: DEFAULT_PORT[x.id] ?? 3306 }))}>
                <Hex color={p.color} filled={p.provider === x.id} size={34}>{PROVIDER_SHORT[x.id]}</Hex>
                <span><strong>{x.name}</strong><small>{x.installed ? x.description : x.problem}</small></span>
              </button>
            ))}
          </div>
          <div className="form">
            {field('Name', 'name', 'Production analytics', 'text', 'half')}
            {field('Folder', 'group', 'Optional', 'text', 'half')}
            {isFile(p.provider) ? (
              <label>{FILE_KIND[p.provider as ProviderId]?.label}
                <span className="joined">
                  <input value={p.file ?? ''} placeholder={FILE_KIND[p.provider as ProviderId]?.example} onChange={(e) => set('file', e.target.value)} />
                  <button type="button" onClick={async () => {
                    const filters = FILE_KIND[p.provider as ProviderId]?.filters;
                    const file = await open({ multiple: false, directory: false, filters });
                    if (typeof file === 'string') set('file', file);
                  }}><FolderOpen size={15} />Browse</button>
                </span>
              </label>
            ) : (
              <>
                {field('Host', 'host', 'localhost', 'text', 'most')}
                {field('Port', 'port', '', 'number', 'least')}
                {field('Database', 'database', DEFAULT_DATABASE[p.provider as ProviderId] ?? 'All databases', 'text', 'half')}
                {field('Timeout (seconds)', 'timeoutSeconds', '15', 'number', 'half')}
                {field('Username', 'username', DEFAULT_USER[p.provider as ProviderId] ?? 'root', 'text', 'half')}
                <label className="half">Password
                  <input type="password" autoComplete="off" value={password} placeholder={initial ? 'Stored password unchanged' : ''}
                    onChange={(e) => setPassword(e.target.value)} />
                </label>
                <label>SSL/TLS
                  <select value={p.ssl} onChange={(e) => set('ssl', e.target.value)}>
                    <option value="disable">Disabled</option>
                    <option value="require">Encrypt, do not verify certificate</option>
                    <option value="verify-ca">Encrypt, verify certificate authority</option>
                    <option value="verify-full">Encrypt, verify authority and server name</option>
                  </select>
                </label>
                {p.ssl !== 'disable' && <>
                  {filePicker('CA certificate', 'sslCa', 'Optional, for a private authority')}
                  {filePicker('Client certificate', 'sslCert', 'Optional')}
                  {filePicker('Client key', 'sslKey', 'Optional')}
                </>}
                <div className="section">
                  <Switch label="Connect through an SSH tunnel" checked={p.sshHost !== undefined} onChange={(on) => setP((old) => ({ ...old, ...(on
                    ? { sshHost: '', sshPort: 22, sshUser: '', sshAuth: 'password', host: old.host || 'localhost' }
                    : { sshHost: undefined, sshPort: undefined, sshUser: undefined, sshAuth: undefined, sshKeyFile: undefined, sshFingerprint: undefined }) }))} />
                </div>
                {p.sshHost !== undefined && <>
                  <p className="hint">Host and port above are the database as the SSH server sees it, often localhost.</p>
                  {field('SSH host', 'sshHost', 'bastion.example.com', 'text', 'most')}
                  {field('SSH port', 'sshPort', '22', 'number', 'least')}
                  {field('SSH username', 'sshUser', 'deploy', 'text', 'half')}
                  <label className="half">Sign in with
                    <select value={p.sshAuth} onChange={(e) => set('sshAuth', e.target.value)}><option value="password">Password</option><option value="key">Private key file</option></select>
                  </label>
                  {p.sshAuth === 'key' && filePicker('Private key', 'sshKeyFile', 'C:\\Users\\you\\.ssh\\id_ed25519')}
                  <label>{p.sshAuth === 'key' ? 'Key passphrase' : 'SSH password'}
                    <input type="password" autoComplete="off" value={sshSecret} placeholder={initial ? 'Stored value unchanged' : p.sshAuth === 'key' ? 'Leave empty if the key has none' : ''} onChange={(e) => setSshSecret(e.target.value)} />
                  </label>
                  {p.sshFingerprint && <label>Trusted server fingerprint
                    <span className="joined"><input readOnly value={p.sshFingerprint} /><button type="button" onClick={() => set('sshFingerprint', undefined)}>Forget</button></span>
                  </label>}
                </>}
              </>
            )}
            <label className="half">Environment
              <select value={p.environment ?? 'development'} onChange={(e) => setP((old) => ({ ...old, environment: e.target.value, readOnly: e.target.value === 'production' || old.readOnly }))}>
                <option value="development">Development</option>
                <option value="staging">Staging</option>
                <option value="production">Production</option>
              </select>
            </label>
            <label className="half">Writing
              <span className="inline"><Switch label="Open read-only" checked={!!p.readOnly} onChange={(v) => set('readOnly', v)} /></span>
            </label>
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
          {hostKey && <p className="notice host-key" ref={(el) => el?.scrollIntoView({ block: 'nearest' })}><span>Compare this with your server's fingerprint before trusting it.<code>{hostKey}</code></span>
            <button type="button" onClick={() => { set('sshFingerprint', hostKey); setHostKey(undefined); setStatus({ ok: true, text: 'Fingerprint trusted. Test the connection again, then save.' }); }}>Trust this server</button></p>}
          {status && <p className={`notice ${status.ok ? 'good' : 'bad'}`}>{status.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}{status.text}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" disabled={busy} onClick={() => void attempt(() => api.test(p, secret, sshSecret || undefined), () => setStatus({ ok: true, text: 'Connection succeeded.' }))}>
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
