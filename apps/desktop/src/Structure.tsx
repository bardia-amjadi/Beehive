import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { KeyRound, Pencil, Plus, TextCursorInput, Trash2 } from 'lucide-react';
import type { ColumnSpec, ForeignKeySpec, ProviderId, SchemaChange, TableDetail, TableRef } from '../../../packages/contracts/src/index';
import { api, errorText } from './api';
import { blankColumn, ChangeDialog, ColumnFields, ColumnPicker, ForeignKeyFields } from './SchemaDialogs';
import { IconButton, Switch } from './ui';

type Action =
  | { kind: 'addColumn' } | { kind: 'alterColumn' | 'renameColumn' | 'dropColumn'; column: string }
  | { kind: 'createIndex' | 'addForeignKey' | 'addConstraint' | 'renameTable' | 'dropTable' }
  | { kind: 'dropIndex'; name: string }
  | { kind: 'dropConstraint'; name: string; type: 'check' | 'unique' | 'primary key' | 'foreign key' };

const TITLES: Record<Action['kind'], string> = {
  addColumn: 'Add column', alterColumn: 'Edit column', renameColumn: 'Rename column', dropColumn: 'Delete column',
  createIndex: 'Create index', addForeignKey: 'Add foreign key', addConstraint: 'Add constraint',
  renameTable: 'Rename table', dropTable: 'Delete table', dropIndex: 'Delete index', dropConstraint: 'Delete constraint',
};

function Editor({ action, detail, tables, connectionId, provider, schema, table, onClose, onDone }: {
  action: Action; detail: TableDetail; tables: TableRef[]; connectionId: string; provider: ProviderId; schema: string; table: string;
  onClose(): void; onDone(change: SchemaChange): void;
}) {
  const existing = 'column' in action ? detail.columns.find((c) => c.name === action.column) : undefined;
  const [column, setColumn] = useState<ColumnSpec>(existing
    ? { name: existing.name, type: existing.type, nullable: existing.nullable, defaultValue: existing.defaultValue ?? '', primaryKey: false }
    : blankColumn());
  const [name, setName] = useState(action.kind === 'renameColumn' ? action.column : action.kind === 'renameTable' ? table : '');
  const [columns, setColumns] = useState<string[]>([]);
  const [unique, setUnique] = useState(false);
  const [type, setType] = useState<'check' | 'unique' | 'primary key'>('check');
  const [expression, setExpression] = useState('');
  const [foreignKey, setForeignKey] = useState<ForeignKeySpec>({ columns: [], refTable: '', refColumns: [], onDelete: 'NO ACTION' });
  const names = detail.columns.map((c) => c.name);
  const on = { schema, table };

  const build = (): SchemaChange => {
    switch (action.kind) {
      case 'addColumn': return { ...on, kind: action.kind, column };
      case 'alterColumn': return { ...on, kind: action.kind, column };
      case 'renameColumn': return { ...on, kind: action.kind, column: action.column, newName: name };
      case 'dropColumn': return { ...on, kind: action.kind, column: action.column };
      case 'createIndex': return { ...on, kind: action.kind, name, columns, unique };
      case 'addForeignKey': return { ...on, kind: action.kind, foreignKey };
      case 'addConstraint': return { ...on, kind: action.kind, name, type, columns, expression };
      case 'renameTable': return { ...on, kind: action.kind, newName: name };
      case 'dropTable': return { ...on, kind: action.kind };
      case 'dropIndex': return { ...on, kind: action.kind, name: action.name };
      case 'dropConstraint': return { ...on, kind: action.kind, name: action.name, type: action.type };
    }
  };

  const nameField = (label: string) => <div className="form"><label>{label}<input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></label></div>;
  let body: ReactNode;
  if (action.kind === 'addColumn' || action.kind === 'alterColumn') body = <ColumnFields value={column} onChange={setColumn} provider={provider} fixedName={action.kind === 'alterColumn'} />;
  else if (action.kind === 'renameColumn' || action.kind === 'renameTable') body = nameField('New name');
  else if (action.kind === 'createIndex') body = <>{nameField('Index name')}<ColumnPicker label="Columns, in order" names={names} value={columns} onChange={setColumns} /><Switch label="Unique" checked={unique} onChange={setUnique} /></>;
  else if (action.kind === 'addForeignKey') body = <ForeignKeyFields value={foreignKey} onChange={setForeignKey} columns={names} tables={tables}
    loadColumns={(t) => api.table(connectionId, schema, t).then((d) => d.columns.map((c) => c.name))} />;
  else if (action.kind === 'addConstraint') body = (
    <>
      {nameField('Constraint name (optional)')}
      <div className="form"><label>Type<select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
        <option value="check">Check</option><option value="unique">Unique</option><option value="primary key">Primary key</option></select></label>
        {type === 'check' && <label>Expression<input value={expression} placeholder="price > 0" onChange={(e) => setExpression(e.target.value)} /></label>}</div>
      {type !== 'check' && <ColumnPicker label="Columns" names={names} value={columns} onChange={setColumns} />}
    </>
  );

  return (
    <ChangeDialog title={TITLES[action.kind]} connectionId={connectionId} build={build} onClose={onClose} onDone={onDone}
      danger={action.kind.startsWith('drop')} wide={action.kind === 'addColumn' || action.kind === 'alterColumn'}>
      {body}
    </ChangeDialog>
  );
}

function Section({ title, add, onAdd, empty, children }: { title: string; add?: string; onAdd?(): void; empty: boolean; children: ReactNode }) {
  return (
    <section className="card">
      <header><h2>{title}</h2><span className="spacer" />{add && <button onClick={onAdd}><Plus size={14} />{add}</button>}</header>
      {empty ? <p className="muted none">None.</p> : children}
    </section>
  );
}

export function Structure({ connectionId, provider, schema, table, onChanged }: {
  connectionId: string; provider: ProviderId; schema: string; table: string; onChanged(change: SchemaChange): void;
}) {
  const [detail, setDetail] = useState<TableDetail>();
  const [tables, setTables] = useState<TableRef[]>([]);
  const [action, setAction] = useState<Action>();
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setError('');
    api.table(connectionId, schema, table).then(setDetail, (e) => setError(errorText(e)));
    api.tables(connectionId).then((all) => setTables(all.filter((t) => t.schema === schema)), () => {});
  }, [connectionId, schema, table]);
  useEffect(load, [load]);

  if (!detail) return <div className="pane">{error ? <pre className="notice bad">{error}</pre> : <p className="hint">Reading structure…</p>}</div>;
  const object = tables.find((t) => t.name === table);
  const readOnly = provider === 'json' || provider === 'excel' || provider === 'csv' || provider === 'parquet' || provider === 'redis' || (!!object && object.kind !== 'table');
  const full = provider !== 'sqlite';

  return (
    <div className="structure">
      {readOnly && <p className="notice">The structure can’t be changed here.</p>}
      {!full && !readOnly && <p className="muted">SQLite cannot change column types, or add keys and constraints to an existing table.</p>}
      <Section title="Columns" add={readOnly ? undefined : 'Add column'} onAdd={() => setAction({ kind: 'addColumn' })} empty={false}>
        <table className="plain-table">
          <thead><tr><th>Name</th><th>Type</th><th>Nullable</th><th>Default</th><th /></tr></thead>
          <tbody>{detail.columns.map((c) => (
            <tr key={c.name}>
              <td>{!!c.primaryKey && <KeyRound size={12} className="key" />} {c.name}</td>
              <td>{c.type}</td><td>{c.nullable ? 'yes' : 'no'}</td><td>{c.defaultValue ?? ''}</td>
              <td className="actions">{!readOnly && <>
                {full && <IconButton icon={Pencil} label={`Edit ${c.name}`} onClick={() => setAction({ kind: 'alterColumn', column: c.name })} />}
                <IconButton icon={TextCursorInput} label={`Rename ${c.name}`} onClick={() => setAction({ kind: 'renameColumn', column: c.name })} />
                <IconButton icon={Trash2} label={`Delete ${c.name}`} onClick={() => setAction({ kind: 'dropColumn', column: c.name })} />
              </>}</td>
            </tr>
          ))}</tbody>
        </table>
      </Section>
      <Section title="Indexes" add={readOnly ? undefined : 'Create index'} onAdd={() => setAction({ kind: 'createIndex' })} empty={!detail.indexes.length}>
        <ul>{detail.indexes.map((i) => (
          <li key={i.name}><strong>{i.name}</strong><code>{i.columns.join(', ')}</code>{i.unique && <span className="badge warn">unique</span>}<span className="spacer" />
            {/* Indexes backing a constraint are removed by deleting the constraint. */}
            {!detail.constraints.some((c) => c.name === i.name) && !i.name.startsWith('sqlite_autoindex') &&
              <IconButton icon={Trash2} label={`Delete index ${i.name}`} onClick={() => setAction({ kind: 'dropIndex', name: i.name })} />}</li>
        ))}</ul>
      </Section>
      <Section title="Foreign keys" add={full && !readOnly ? 'Add foreign key' : undefined} onAdd={() => setAction({ kind: 'addForeignKey' })} empty={!detail.foreignKeys.length}>
        <ul>{detail.foreignKeys.map((f) => (
          <li key={f.name}><strong>{f.columns.join(', ')}</strong><code>→ {f.refTable} ({f.refColumns.join(', ')})</code><span className="spacer" />
            {full && <IconButton icon={Trash2} label={`Delete foreign key ${f.name}`} onClick={() => setAction({ kind: 'dropConstraint', name: f.name, type: 'foreign key' })} />}</li>
        ))}</ul>
      </Section>
      {full && (
        <Section title="Constraints" add={readOnly ? undefined : 'Add constraint'} onAdd={() => setAction({ kind: 'addConstraint' })} empty={!detail.constraints.length}>
          <ul>{detail.constraints.map((c) => (
            <li key={c.name}><strong>{c.name}</strong><code>{c.definition}</code><span className="spacer" />
              <IconButton icon={Trash2} label={`Delete constraint ${c.name}`} onClick={() => setAction({ kind: 'dropConstraint', name: c.name, type: c.type })} /></li>
          ))}</ul>
        </Section>
      )}
      {!readOnly && (
        <div className="row">
          <button onClick={() => setAction({ kind: 'renameTable' })}><TextCursorInput size={14} />Rename table</button>
          <button className="risk" onClick={() => setAction({ kind: 'dropTable' })}><Trash2 size={14} />Delete table</button>
        </div>
      )}
      {action && <Editor action={action} detail={detail} tables={tables} connectionId={connectionId} provider={provider} schema={schema} table={table}
        onClose={() => setAction(undefined)} onDone={(change) => {
          setAction(undefined);
          onChanged(change);
          if (change.kind !== 'dropTable' && change.kind !== 'renameTable') load();
        }} />}
    </div>
  );
}
