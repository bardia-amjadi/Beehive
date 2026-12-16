import { Lock, LockOpen, ShieldAlert } from 'lucide-react';
import type { Connection } from './api';

/** Stays above a tab whenever the connection is production or read-only. */
export function SafetyBar({ connection: c, onLock }: { connection?: Connection; onLock(c: Connection, locked: boolean): void }) {
  if (!c?.connected || (c.environment !== 'production' && !c.readOnly)) return null;
  const production = c.environment === 'production';
  return (
    <div className={`safety ${production ? 'production' : ''}`}>
      {production ? <ShieldAlert size={15} /> : <Lock size={15} />}
      <strong>{production ? 'Production' : c.name}</strong>
      <span>{c.locked ? 'Read-only. Changes are refused.' : production ? 'Writing is unlocked. Changes affect live data.' : 'Writing is unlocked.'}</span>
      <span className="spacer" />
      <button onClick={() => onLock(c, !c.locked)}>{c.locked ? <><LockOpen size={13} />Unlock writing</> : <><Lock size={13} />Lock</>}</button>
    </div>
  );
}
