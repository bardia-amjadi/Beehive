import type { Cell } from '../../../packages/contracts/src/index';

export function Value({ v }: { v: Cell | undefined }) {
  if (v === undefined) return <i className="muted">default</i>;
  if (v === null) return <i className="muted">NULL</i>;
  return <>{v.length > 300 ? `${v.slice(0, 300)}…` : v}</>;
}

export function Grid({ columns, rows }: { columns: string[]; rows: Cell[][] }) {
  return (
    <div className="grid">
      <table>
        <thead><tr><th>#</th>{columns.map((c, i) => <th key={i}><div>{c}</div></th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}><td className="muted">{i + 1}</td>{r.map((v, j) => <td key={j} title={v?.slice(0, 2000)}><Value v={v} /></td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
