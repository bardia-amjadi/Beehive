/** Turns each database's EXPLAIN output into one tree. */
import type { PlanNode } from '../../contracts/src/index';

const num = (v: unknown) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));

export function postgresPlan(json: string): PlanNode {
  const node = (p: any): PlanNode => ({
    title: [p['Node Type'], p['Join Type'] && p['Node Type'].includes('Join') ? `(${p['Join Type']})` : ''].filter(Boolean).join(' '),
    target: [p['Relation Name'], p['Index Name'] && `using ${p['Index Name']}`].filter(Boolean).join(' ') || undefined,
    detail: p['Filter'] ?? p['Index Cond'] ?? p['Hash Cond'] ?? p['Merge Cond'] ?? p['Sort Key']?.join(', '),
    rows: num(p['Plan Rows']), cost: num(p['Total Cost']),
    warning: p['Node Type'] === 'Seq Scan' ? 'Reads the whole table' : undefined,
    children: (p.Plans ?? []).map(node),
  });
  return node(JSON.parse(json)[0].Plan);
}

/** MySQL and MariaDB nest objects; "table" entries are the real steps and the rest describe them. */
export function mysqlPlan(json: string): PlanNode {
  const label = (key: string) => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const walk = (value: any): PlanNode[] => {
    if (Array.isArray(value)) return value.flatMap(walk);
    if (!value || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, child]: [string, any]): PlanNode[] => {
      if (!child || typeof child !== 'object' || ['cost_info', 'used_columns', 'possible_keys', 'used_key_parts', 'ref'].includes(key)) return [];
      if (key === 'table') {
        const full = child.access_type === 'ALL';
        return [{
          title: full ? 'Full table scan' : child.access_type ? `Access: ${child.access_type}` : 'Table',
          target: [child.table_name, child.key && `using ${child.key}`].filter(Boolean).join(' '),
          detail: child.attached_condition,
          rows: num(child.rows_examined_per_scan ?? child.rows), cost: num(child.cost_info?.prefix_cost ?? child.cost),
          warning: full ? 'Reads the whole table' : undefined,
          children: walk(child),
        }];
      }
      const children = walk(child);
      return Array.isArray(child) || key === 'query_block' ? children : [{ title: label(key), cost: num(child.cost_info?.query_cost ?? child.cost), children }];
    });
  };
  const block = JSON.parse(json).query_block ?? {};
  return { title: 'Query', cost: num(block.cost_info?.query_cost ?? block.cost), children: walk(block) };
}

/** Rows of SQLite's EXPLAIN QUERY PLAN: id, parent, unused, text. */
export function sqlitePlan(rows: (string | null)[][]): PlanNode {
  const root: PlanNode = { title: 'Query', children: [] };
  const byId = new Map<string, PlanNode>([['0', root]]);
  for (const [id, parent, , text] of rows) {
    const full = /^SCAN (?!.*\bINDEX\b)/.test(text!) && !/CONSTANT ROW/.test(text!);
    const node: PlanNode = { title: text!, warning: full ? 'Reads the whole table' : undefined, children: [] };
    byId.set(id!, node);
    (byId.get(parent!) ?? root).children.push(node);
  }
  return root;
}

/** SQL Server's showplan XML: RelOp elements nested inside each other. */
export function sqlServerPlan(xml: string): PlanNode {
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  const root: PlanNode = { title: 'Query', children: [] };
  const stack = [root];
  for (const [tag] of xml.matchAll(/<RelOp\s[^>]*>|<\/RelOp>|<Object\s[^>]*>/g)) {
    const current = stack[stack.length - 1];
    if (tag === '</RelOp>') stack.pop();
    else if (tag.startsWith('<Object')) {
      const clean = (v?: string) => v?.replace(/^\[|\]$/g, '');
      const index = clean(attr(tag, 'Index'));
      current.target ??= [clean(attr(tag, 'Table')), index && `using ${index}`].filter(Boolean).join(' ') || undefined;
    } else {
      const operation = attr(tag, 'PhysicalOp') ?? 'Step';
      const node: PlanNode = {
        title: operation, rows: num(attr(tag, 'EstimateRows')), cost: num(attr(tag, 'EstimatedTotalSubtreeCost')),
        warning: /^(Table Scan|Clustered Index Scan)$/.test(operation) ? 'Reads the whole table' : undefined, children: [],
      };
      current.children.push(node);
      if (!tag.endsWith('/>')) stack.push(node);
    }
  }
  return root;
}
