import { useEffect, useState } from 'react';
import { ArrowUpCircle, Download, RefreshCw, X } from 'lucide-react';
import { version } from '../../../package.json';
import type { UpdateInfo } from '../../../packages/contracts/src/index';
import { api, errorText } from './api';
import { IconButton, Switch } from './ui';
import type { Settings } from './settings';

/** Appears only when a newer release exists. Failures on start are silent. */
export function UpdateNotice({ settings, onChange }: { settings: Settings; onChange(s: Settings): void }) {
  const [info, setInfo] = useState<UpdateInfo>();
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (settings.checkUpdates) api.checkUpdate(version).then(setInfo, () => {});
  }, []);
  if (!info?.newer || hidden || info.latest === settings.skippedVersion) return null;
  return (
    <aside className="update" aria-label="Update available">
      <div className="update-head"><ArrowUpCircle size={18} /><strong>Beehive {info.latest} is available</strong>
        <span className="spacer" /><IconButton icon={X} label="Remind me later" onClick={() => setHidden(true)} /></div>
      <p className="muted">You have {info.current}.{info.date && ` Released ${info.date}.`}</p>
      {info.notes && <pre>{info.notes.replace(/^#+\s*/gm, '')}</pre>}
      <div className="update-foot">
        <button className="quiet" onClick={() => onChange({ ...settings, skippedVersion: info.latest })}>Skip this version</button>
        <button className="primary" onClick={() => void api.openRelease(info.url)}><Download size={14} />Get the update</button>
      </div>
    </aside>
  );
}

export function UpdateSettings({ settings, onChange }: { settings: Settings; onChange(s: Settings): void }) {
  const [status, setStatus] = useState<{ text: string; url?: string }>();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true); setStatus(undefined);
    try {
      const info = await api.checkUpdate(version);
      setStatus(info.newer ? { text: `Version ${info.latest} is available.`, url: info.url } : { text: 'You have the newest version.' });
    } catch (e) { setStatus({ text: errorText(e) }); }
    setBusy(false);
  };
  return (
    <>
      <div className="setting"><div><strong>Check for updates when Beehive starts</strong><small>Reads one small file from GitHub. Nothing about you or your databases is sent.</small></div>
        <Switch label="" checked={settings.checkUpdates} onChange={(checkUpdates) => onChange({ ...settings, checkUpdates })} /></div>
      <div className="setting"><div><strong>Updates</strong><small role="status">{status?.text ?? `Installed version ${version}`}</small></div>
        <span className="provider-state">
          {status?.url && <button className="primary" onClick={() => void api.openRelease(status.url!)}><Download size={14} />Get the update</button>}
          <button disabled={busy} onClick={() => void check()}><RefreshCw size={14} />{busy ? 'Checking…' : 'Check now'}</button>
        </span></div>
    </>
  );
}
