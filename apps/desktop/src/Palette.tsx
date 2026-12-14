import { useEffect, useState } from 'react';
import { Search, type LucideIcon } from 'lucide-react';

export interface Command { label: string; hint: string; icon: LucideIcon; run(): void; }

export function Palette({ commands, onClose }: { commands: Command[]; onClose(): void }) {
  const [text, setText] = useState('');
  const [index, setIndex] = useState(0);
  const words = text.toLowerCase().split(/\s+/);
  const shown = commands.filter((c) => words.every((w) => `${c.label} ${c.hint}`.toLowerCase().includes(w))).slice(0, 50);
  const pick = (c?: Command) => { if (c) { onClose(); c.run(); } };
  useEffect(() => { document.querySelector('.palette [aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [index]);
  return (
    <div className="overlay top" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label="Command palette">
        <div className="palette-input"><Search size={17} />
          <input autoFocus placeholder="Search tables, connections and actions" value={text}
            onChange={(e) => { setText(e.target.value); setIndex(0); }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') setIndex((i) => Math.min(i + 1, shown.length - 1));
              else if (e.key === 'ArrowUp') setIndex((i) => Math.max(i - 1, 0));
              else if (e.key === 'Enter') pick(shown[index]);
              else if (e.key === 'Escape') onClose();
              else return;
              e.preventDefault();
            }} />
        </div>
        <ul role="listbox">
          {shown.map((c, i) => (
            <li key={`${c.label}-${c.hint}`} role="option" aria-selected={i === index} onPointerMove={() => setIndex(i)} onClick={() => pick(c)}>
              <c.icon size={15} /><span>{c.label}</span><small>{c.hint}</small>
            </li>
          ))}
          {!shown.length && <li className="none">No matches.</li>}
        </ul>
      </div>
    </div>
  );
}
