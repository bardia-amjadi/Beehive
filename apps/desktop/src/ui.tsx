import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal, type LucideIcon } from 'lucide-react';
import { FILE_PROVIDERS, type ProviderId } from '../../../packages/contracts/src/index';

export const PROVIDER_LABEL: Record<ProviderId, string> = { sqlite: 'SQLite', postgresql: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB', sqlserver: 'SQL Server', json: 'JSON file', excel: 'Excel file', cockroachdb: 'CockroachDB', tidb: 'TiDB', redshift: 'Redshift', csv: 'CSV file', parquet: 'Parquet file', redis: 'Redis' };
export const PROVIDER_SHORT: Record<ProviderId, string> = { sqlite: 'SL', postgresql: 'PG', mysql: 'My', mariadb: 'Ma', sqlserver: 'MS', json: '{ }', excel: 'XL', cockroachdb: 'CR', tidb: 'Ti', redshift: 'RS', csv: 'CSV', parquet: 'PQ', redis: 'Rd' };
export const isFile = (id: ProviderId) => FILE_PROVIDERS.includes(id);
export const isDataFile = (id: ProviderId) => id === 'json' || id === 'excel' || id === 'csv' || id === 'parquet' || id === 'redis';

/** The honeycomb cell is Beehive's mark for a connection: filled when connected. */
export function Hex({ color, size = 28, filled, children }: { color: string; size?: number; filled?: boolean; children?: ReactNode }) {
  return (
    <span className="hex" style={{ width: size, height: size * 1.12, ['--c' as string]: color }} data-filled={filled || undefined}>
      <svg viewBox="0 0 100 112" aria-hidden="true"><path d="M50 4 95 30v52L50 108 5 82V30Z" /></svg>
      <span style={{ fontSize: size * 0.32 }}>{children}</span>
    </span>
  );
}

export function IconButton({ icon: Icon, label, onClick, disabled, active }:
  { icon: LucideIcon; label: string; onClick?(): void; disabled?: boolean; active?: boolean }) {
  return (
    <button type="button" className={`icon ${active ? 'on' : ''}`} title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      <Icon size={16} />
    </button>
  );
}

export interface MenuItem { label: string; icon: LucideIcon; run(): void; danger?: boolean; }

/** Fixed-position menu so scrolling panels never clip it. */
export function Menu({ label, items, children, icon: Icon = MoreHorizontal }:
  { label: string; items?: MenuItem[]; children?: ReactNode; icon?: LucideIcon }) {
  const [at, setAt] = useState<{ x: number; y: number }>();
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at) return;
    const away = (e: Event) => { if (!pop.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setAt(undefined); };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setAt(undefined);
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', away); window.removeEventListener('keydown', key); };
  }, [at]);
  useLayoutEffect(() => {
    const el = pop.current;
    if (!el || !at) return;
    el.style.left = `${Math.max(8, Math.min(at.x, window.innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(at.y, window.innerHeight - el.offsetHeight - 8))}px`;
  }, [at]);
  return (
    <>
      <button type="button" ref={button} className="icon" title={label} aria-label={label} aria-expanded={!!at}
        onClick={() => { const r = button.current!.getBoundingClientRect(); setAt(at ? undefined : { x: r.left, y: r.bottom + 4 }); }}>
        <Icon size={16} />
      </button>
      {at && (
        <div className="popover" ref={pop} style={{ left: at.x, top: at.y }}>
          {items?.map(({ label: text, icon: I, run, danger }) => (
            <button key={text} type="button" className={danger ? 'risk' : ''} onClick={() => { setAt(undefined); run(); }}><I size={15} />{text}</button>
          ))}
          {children}
        </div>
      )}
    </>
  );
}

export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return <div className="empty"><Icon size={28} strokeWidth={1.4} /><h3>{title}</h3>{children && <div>{children}</div>}</div>;
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <i aria-hidden="true" />{label}
    </label>
  );
}
