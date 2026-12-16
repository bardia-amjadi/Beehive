import { useState, type ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ColumnSpec, ForeignKeySpec, ProviderId, SchemaChange, TableRef } from '../../../packages/contracts/src/index';
import { api, errorText } from './api';
import { Modal } from './Modal';
import { IconButton, Switch } from './ui';

export const TYPES: Record<ProviderId, string[]> = {
  sqlite: ['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB', 'DATE', 'DATETIME', 'BOOLEAN'],
  json: [], excel: [], csv: [], parquet: [], redis: [], // data files have no schema editing
  sqlserver: ['int', 'bigint', 'int IDENTITY(1,1)', 'nvarchar(255)', 'nvarchar(max)', 'bit', 'decimal(12,2)', 'float', 'date', 'datetime2', 'uniqueidentifier'],
  postgresql: ['integer', 'bigint', 'serial', 'text', 'varchar(255)', 'boolean', 'numeric(12,2)', 'double precision', 'date', 'timestamptz', 'uuid', 'jsonb'],
  mysql: ['int', 'bigint', 'int AUTO_INCREMENT', 'varchar(255)', 'text', 'boolean', 'decimal(12,2)', 'double', 'date', 'datetime', 'json'],
  cockroachdb: ['int8', 'serial', 'string', 'varchar(255)', 'bool', 'decimal(12,2)', 'float8', 'date', 'timestamptz', 'uuid', 'jsonb'],
  redshift: ['integer', 'bigint', 'integer identity(1,1)', 'varchar(255)', 'varchar(max)', 'boolean', 'decimal(12,2)', 'double precision', 'date', 'timestamptz', 'super'],
  tidb: ['int', 'bigint', 'int AUTO_INCREMENT', 'varchar(255)', 'text', 'boolean', 'decimal(12,2)', 'double', 'date', 'datetime', 'json'],
  mariadb: ['int', 'bigint', 'int AUTO_INCREMENT', 'varchar(255)', 'text', 'boolean', 'decimal(12,2)', 'double', 'date', 'datetime', 'uuid'],
};
export const blankColumn = (): ColumnSpec => ({ name: '', type: '', nullable: true, defaultValue: '', primaryKey: false });
const ON_DELETE = ['NO ACTION', 'CASCADE', 'SET NULL', 'RESTRICT'] as const;

/** Every schema change goes through here: fill in, review the exact SQL, then apply. */
export function ChangeDialog({ title, connectionId, build, children, danger, wide, onClose, onDone }: {
  title: string; connectionId: string; build(): SchemaChange; children?: ReactNode; danger?: boolean; wide?: boolean;
  onClose(): void; onDone(change: SchemaChange): void;
}) {
  const [review, setReview] = useState<{ change: SchemaChange; sql: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  return (
    <Modal title={title} onClose={onClose} wide={wide}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          if (review) { await api.alter(connectionId, review.change); onDone(review.change); return; }
          const change = build();
          setReview({ change, sql: (await api.preview(connectionId, change)).join(';\n') + ';' });
        });
      }}>
        <div className="modal-body">
          <div hidden={!!review}>{children}</div>
          {review && <><p className="muted">This SQL will run on your database{danger ? '. It cannot be undone' : ''}.</p><pre className="code">{review.sql}</pre></>}
          {error && <pre className="notice bad">{error}</pre>}
        </div>
        <div className="modal-foot">
          {review && children && <button type="button" onClick={() => { setReview(undefined); setError(''); }}>Back</button>}
          <span className="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button className={review && danger ? 'danger' : 'primary'} disabled={busy}>{review ? 'Apply change' : 'Review SQL'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ColumnFields({ value, onChange, provider, keyable, fixedName }:
  { value: ColumnSpec; onChange(c: ColumnSpec): void; provider: ProviderId; keyable?: boolean; fixedName?: boolean }) {
  const set = (patch: Partial<ColumnSpec>) => onChange({ ...value, ...patch });
  return (
    <div className="column-row">
      <input aria-label="Column name" placeholder="name" value={value.name} disabled={fixedName} onChange={(e) => set({ name: e.target.value })} />
      <input aria-label="Data type" placeholder="type" list="sql-types" value={value.type} onChange={(e) => set({ type: e.target.value })} />
      <input aria-label="Default" placeholder="default (SQL)" value={value.defaultValue} onChange={(e) => set({ defaultValue: e.target.value })} />
      <Switch label="Nullable" checked={value.nullable && !value.primaryKey} onChange={(nullable) => set({ nullable })} />
      {keyable && <Switch label="Key" checked={value.primaryKey} onChange={(primaryKey) => set({ primaryKey })} />}
      <datalist id="sql-types">{TYPES[provider].map((t) => <option key={t} value={t} />)}</datalist>
    </div>
  );
}

export function ColumnPicker({ names, value, onChange, label }: { names: string[]; value: string[]; onChange(v: string[]): void; label: string }) {
  return (
    <fieldset className="picker">
      <legend>{label}</legend>
      {names.map((n) => (
        <button type="button" key={n} aria-pressed={value.includes(n)} onClick={() => onChange(value.includes(n) ? value.filter((x) => x !== n) : [...value, n])}>
          {value.includes(n) && <b>{value.indexOf(n) + 1}</b>}{n}
        </button>
      ))}
    </fieldset>
  );
}

export function ForeignKeyFields({ value, onChange, columns, tables, loadColumns }: {
  value: ForeignKeySpec; onChange(f: ForeignKeySpec): void; columns: string[]; tables: TableRef[]; loadColumns(table: string): Promise<string[]>;
}) {
  const [targets, setTargets] = useState<string[]>([]);
  return (
    <div className="form">
      <div><ColumnPicker label="Columns in this table" names={columns} value={value.columns} onChange={(v) => onChange({ ...value, columns: v })} /></div>
      <label className="half">References table
        <select value={value.refTable} onChange={(e) => {
          onChange({ ...value, refTable: e.target.value, refColumns: [] });
          void loadColumns(e.target.value).then(setTargets, () => setTargets([]));
        }}>
          <option value="">Choose a table</option>
          {tables.filter((t) => t.kind === 'table').map((t) => <option key={t.name}>{t.name}</option>)}
        </select>
      </label>
      <label className="half">On delete
        <select value={value.onDelete} onChange={(e) => onChange({ ...value, onDelete: e.target.value as ForeignKeySpec['onDelete'] })}>
          {ON_DELETE.map((o) => <option key={o}>{o}</option>)}
        </select>
      </label>
      {!!targets.length && <div><ColumnPicker label="Referenced columns, in the same order" names={targets} value={value.refColumns} onChange={(v) => onChange({ ...value, refColumns: v })} /></div>}
    </div>
  );
}

export function NewTableDialog({ connectionId, provider, schema, tables, onClose, onDone }: {
  connectionId: string; provider: ProviderId; schema: string; tables: TableRef[]; onClose(): void; onDone(name: string): void;
}) {
  const [name, setName] = useState('');
  const [columns, setColumns] = useState<ColumnSpec[]>([{ ...blankColumn(), name: 'id', type: TYPES[provider][provider === 'sqlite' ? 0 : 2], primaryKey: true }, blankColumn()]);
  const [foreignKeys, setForeignKeys] = useState<ForeignKeySpec[]>([]);
  const named = columns.filter((c) => c.name.trim());
  return (
    <ChangeDialog title={`New table in ${schema}`} connectionId={connectionId} wide onClose={onClose} onDone={() => onDone(name)}
      build={() => ({ kind: 'createTable', schema, table: name, columns: named, foreignKeys })}>
      <div className="form">
        <label>Table name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="invoices" /></label>
      </div>
      <h3 className="block">Columns</h3>
      {columns.map((c, i) => (
        <div className="removable" key={i}>
          <ColumnFields value={c} provider={provider} keyable onChange={(next) => setColumns(columns.map((x, j) => (j === i ? next : x)))} />
          <IconButton icon={Trash2} label="Remove column" onClick={() => setColumns(columns.filter((_, j) => j !== i))} />
        </div>
      ))}
      <button type="button" onClick={() => setColumns([...columns, blankColumn()])}><Plus size={14} />Add column</button>
      <h3 className="block">Foreign keys</h3>
      {foreignKeys.map((f, i) => (
        <div className="removable boxed" key={i}>
          <ForeignKeyFields value={f} columns={named.map((c) => c.name)} tables={tables}
            loadColumns={(t) => api.table(connectionId, schema, t).then((d) => d.columns.map((c) => c.name))}
            onChange={(next) => setForeignKeys(foreignKeys.map((x, j) => (j === i ? next : x)))} />
          <IconButton icon={Trash2} label="Remove foreign key" onClick={() => setForeignKeys(foreignKeys.filter((_, j) => j !== i))} />
        </div>
      ))}
      <button type="button" onClick={() => setForeignKeys([...foreignKeys, { columns: [], refTable: '', refColumns: [], onDelete: 'NO ACTION' }])}><Plus size={14} />Add foreign key</button>
    </ChangeDialog>
  );
}
