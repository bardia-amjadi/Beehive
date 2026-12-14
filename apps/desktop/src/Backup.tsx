import { useEffect, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { CheckCircle2, DatabaseBackup, FileUp, History, TriangleAlert } from 'lucide-react';
import type { BackupInfo } from '../../../packages/contracts/src/index';
import { api, errorText, type Connection } from './api';
import { Modal } from './Modal';
import { useJob } from './Transfer';

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export function BackupDialog({ connection: c, onClose, onRestored }: { connection: Connection; onClose(): void; onRestored(): void }) {
  const [mode, setMode] = useState<'backup' | 'restore'>('backup');
  const [info, setInfo] = useState<BackupInfo>();
  const [file, setFile] = useState('');
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const { job, run, cancel } = useJob();
  const sqlite = c.provider === 'sqlite';
  const target = sqlite ? c.name : c.database ?? '';

  useEffect(() => { api.backupInfo(c.id).then(setInfo, (e) => setError(errorText(e))); }, [c.id]);

  const filters = () => [{ name: 'Backup', extensions: [info!.extension] }];
  const create = async () => {
    setError(''); setDone('');
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const path = await save({ defaultPath: `${target}-${stamp}.${info!.extension}`, filters: filters() });
      if (!path) return;
      const result = await run((jobId) => api.runBackup(c.id, path, jobId));
      setDone(`Saved ${size(result.bytes)} to ${path}`);
    } catch (e) { setError(errorText(e)); }
  };
  const choose = async () => {
    try {
      const path = await open({ multiple: false, directory: false, filters: filters() });
      if (path) { setFile(path); setDone(''); setError(''); }
    } catch (e) { setError(errorText(e)); }
  };
  const restore = async () => {
    setError(''); setDone('');
    try {
      const result = await run((jobId) => api.restoreBackup(c.id, file, jobId));
      setDone(result.previous ? `Restored. The previous file was kept as ${result.previous}` : 'Restored.');
      setTyped(''); setFile('');
      onRestored();
    } catch (e) { setError(errorText(e)); }
  };

  return (
    <Modal title={`Back up or restore ${c.name}`} onClose={onClose} wide>
      <div className="modal-body">
        <div className="segmented" role="tablist">
          <button role="tab" aria-selected={mode === 'backup'} disabled={!!job} onClick={() => { setMode('backup'); setDone(''); setError(''); }}><DatabaseBackup size={14} />Back up</button>
          <button role="tab" aria-selected={mode === 'restore'} disabled={!!job} onClick={() => { setMode('restore'); setDone(''); setError(''); }}><History size={14} />Restore</button>
        </div>
        {!info && !error && <p className="muted">Checking backup tools…</p>}
        {info && !info.available && <div className="notice bad">{info.reason}</div>}
        {info?.available && mode === 'backup' && (
          <p className="muted explain">
            {sqlite ? 'Writes a complete, compacted copy of the database file.' : `Writes the database "${target}" with its tables and data. Users and server settings are not included.`}
            {info.tool && <><br />Uses <code>{info.tool}</code></>}
          </p>
        )}
        {info?.available && mode === 'restore' && (
          <>
            <div className="notice warn"><TriangleAlert size={16} />
              <span>{sqlite ? 'The database file is replaced with the backup. A copy of the current file is kept next to it.'
                : c.provider === 'postgresql' ? 'Objects in the backup are dropped and recreated. It runs in one transaction, so a failure changes nothing.'
                  : 'Tables in the backup are dropped and recreated. This cannot be undone, and a failure can leave the database partly restored. Back it up first.'}</span>
            </div>
            <div className="filepick">
              <button disabled={!!job} onClick={() => void choose()}><FileUp size={14} />Choose backup file</button>
              <span className="muted">{file ? file.split(/[\\/]/).pop() : `A .${info.extension} file`}</span>
            </div>
            {file && (
              <label className="confirm-name"><span>Type <strong>{target}</strong> to confirm</span>
                <input value={typed} disabled={!!job} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
              </label>
            )}
          </>
        )}
        {job && <><div className="progress" role="progressbar" aria-label={mode === 'backup' ? 'Backing up' : 'Restoring'} /><p role="status">{mode === 'backup' ? 'Backing up…' : 'Restoring…'}</p></>}
        {error && <pre className="notice bad">{error}</pre>}
        {done && <div className="notice good" role="status"><CheckCircle2 size={15} />{done}</div>}
      </div>
      <div className="modal-foot">
        <span className="spacer" />
        {job && !(sqlite && mode === 'restore') ? <button onClick={cancel}>Cancel</button> : <button disabled={!!job} onClick={onClose}>Close</button>}
        {mode === 'backup'
          ? <button className="primary" disabled={!!job || !info?.available} onClick={() => void create()}><DatabaseBackup size={14} />Choose file and back up</button>
          : <button className="danger" disabled={!!job || !file || typed !== target} onClick={() => void restore()}><History size={14} />Restore backup</button>}
      </div>
    </Modal>
  );
}
