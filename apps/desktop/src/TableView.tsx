import { useState } from 'react';
import { Rows3, Wrench } from 'lucide-react';
import type { ProviderId, SchemaChange } from '../../../packages/contracts/src/index';
import { DataViewer } from './DataViewer';
import { Structure } from './Structure';

export function TableView({ production, connectionId, provider, schema, table, pageSize, onChanged }: { production?: boolean;
  connectionId: string; provider: ProviderId; schema: string; table: string; pageSize: number; onChanged(change: SchemaChange): void;
}) {
  const [mode, setMode] = useState<'data' | 'structure'>('data');
  // Bumped after a schema change so the data view reloads with the new columns.
  const [revision, setRevision] = useState(0);
  return (
    <div className="pane">
      <div className="viewswitch" role="tablist">
        <button role="tab" aria-selected={mode === 'data'} onClick={() => setMode('data')}><Rows3 size={14} />Data</button>
        <button role="tab" aria-selected={mode === 'structure'} onClick={() => setMode('structure')}><Wrench size={14} />Structure</button>
      </div>
      <div className="viewbody" hidden={mode !== 'data'}><DataViewer production={production} key={revision} connectionId={connectionId} schema={schema} table={table} pageSize={pageSize} /></div>
      {mode === 'structure' && <div className="viewbody"><Structure connectionId={connectionId} provider={provider} schema={schema} table={table}
        onChanged={(c) => { setRevision((r) => r + 1); onChanged(c); }} /></div>}
    </div>
  );
}
