import { useState } from 'react';
import { Copy, X } from 'lucide-react';
import type { Cell } from '../../../packages/contracts/src/index';
import { IconButton } from './ui';

export function Value({ v }: { v: Cell | undefined }) {
  if (v === undefined) return <span className="null">default</span>;
  if (v === null) return <span className="null">NULL</span>;
  return <>{v.length > 300 ? `${v.slice(0, 300)}…` : v}</>;
}

const NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
/** Drives alignment and colour; inferred from the values because results carry no types. */
export const kindOf = (values: (Cell | undefined)[]) => {
  const present = values.filter((v): v is string => typeof v === 'string');
  if (!present.length) return '';
  if (present.every((v) => NUMBER.test(v))) return 'num';
  if (present.every((v) => /^\d{4}-\d\d-\d\d/.test(v))) return 'date';
  return '';
};

/** Full text of one record, for values too long to read in the grid. */
export function Inspector({ columns, row, onClose }: { columns: string[]; row: (Cell | undefined)[]; onClose(): void }) {
  return (
    <div className="inspector">
      <div className="inspector-head"><h3>Record</h3><IconButton icon={X} label="Close record" onClick={onClose} /></div>
      <dl>
        {columns.map((c, i) => (
          <div key={`${c}-${i}`}>
            <dt>{c}<IconButton icon={Copy} label={`Copy ${c}`} onClick={() => void navigator.clipboard.writeText(row[i] ?? '').catch(() => {})} /></dt>
            <dd><Value v={row[i]} /></dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function Grid({ columns, rows }: { columns: string[]; rows: Cell[][] }) {
  const [picked, setPicked] = useState<number>();
  const kinds = columns.map((_, i) => kindOf(rows.slice(0, 50).map((r) => r[i])));
  return (
    <div className="with-inspector">
      <div className="grid">
        <table>
          <thead><tr><th className="gutter" />{columns.map((c, i) => <th key={i} className={kinds[i]}><div>{c}</div></th>)}</tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={i} aria-selected={picked === i} onClick={() => setPicked(i)}>
              <td className="gutter">{i + 1}</td>{r.map((v, j) => <td key={j} className={kinds[j]}><Value v={v} /></td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {picked !== undefined && rows[picked] && <Inspector columns={columns} row={rows[picked]} onClose={() => setPicked(undefined)} />}
    </div>
  );
}
