import { useEffect, type ReactNode } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { IconButton } from './ui';

export function Modal({ title, onClose, children, wide }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="overlay">
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><IconButton icon={X} label="Close dialog" onClick={onClose} /></div>
        {children}
      </div>
    </div>
  );
}

export interface Question { title: string; body: string; action: string; run(): void; }
export function Confirm({ q, onClose }: { q: Question; onClose(): void }) {
  return (
    <Modal title={q.title} onClose={onClose}>
      <div className="modal-body confirm"><AlertTriangle size={20} /><pre>{q.body}</pre></div>
      <div className="modal-foot">
        <span className="spacer" />
        <button autoFocus onClick={onClose}>Cancel</button>
        <button className="danger" onClick={() => { onClose(); q.run(); }}>{q.action}</button>
      </div>
    </Modal>
  );
}
