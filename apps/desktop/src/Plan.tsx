import { TriangleAlert } from 'lucide-react';
import type { PlanNode } from '../../../packages/contracts/src/index';

const top = (n: PlanNode): number => Math.max(n.cost ?? 0, ...n.children.map(top));
const count = (v: number) => new Intl.NumberFormat('en', { notation: v >= 1e6 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(v);

function Node({ node, max }: { node: PlanNode; max: number }) {
  return (
    <li>
      <div className={`plan-node ${node.warning ? 'slow' : ''}`}>
        <div className="plan-main"><strong>{node.title}</strong>{node.target && <code>{node.target}</code>}
          {node.warning && <span className="badge warn"><TriangleAlert size={11} />{node.warning}</span>}</div>
        {node.detail && <div className="plan-detail">{node.detail}</div>}
        <div className="plan-numbers">
          {node.rows !== undefined && <span>about {count(node.rows)} rows</span>}
          {node.cost !== undefined && <><span>cost {count(node.cost)}</span><i style={{ width: `${max ? Math.max(2, (node.cost / max) * 120) : 0}px` }} /></>}
        </div>
      </div>
      {node.children.length > 0 && <ul>{node.children.map((c, i) => <Node key={i} node={c} max={max} />)}</ul>}
    </li>
  );
}

export const Plan = ({ root }: { root: PlanNode }) => <div className="plan"><ul><Node node={root} max={top(root)} /></ul></div>;
