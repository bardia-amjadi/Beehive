import { useEffect, type ReactNode } from 'react';

export function Modal({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="overlay">
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export interface Question { title: string; body: string; action: string; run(): void; }
export function Confirm({ q, onClose }: { q: Question; onClose(): void }) {
  return (
    <Modal title={q.title} onClose={onClose}>
      <pre className="confirm-body">{q.body}</pre>
      <div className="row end">
        <button autoFocus onClick={onClose}>Cancel</button>
        <button className="danger" onClick={() => { onClose(); q.run(); }}>{q.action}</button>
      </div>
    </Modal>
  );
}
