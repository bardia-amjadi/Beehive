/** Types shared by the UI, the backend sidecar and every provider. */
export type ProviderId = 'sqlite' | 'postgresql' | 'mysql' | 'mariadb' | 'sqlserver' | 'json' | 'excel' | 'cockroachdb' | 'tidb' | 'redshift' | 'csv' | 'parquet' | 'redis';
/** Databases that speak another database's protocol share its driver and SQL dialect. */
export type Family = 'sqlite' | 'postgresql' | 'mysql' | 'sqlserver' | 'json' | 'excel' | 'csv' | 'parquet' | 'redis';
export const FAMILY: Record<ProviderId, Family> = {
  sqlite: 'sqlite', postgresql: 'postgresql', cockroachdb: 'postgresql', redshift: 'postgresql',
  mysql: 'mysql', mariadb: 'mysql', tidb: 'mysql', sqlserver: 'sqlserver', json: 'json', excel: 'excel', csv: 'csv', parquet: 'parquet', redis: 'redis',
};
export const PROVIDER_IDS = Object.keys(FAMILY) as ProviderId[];
export const family = (id: ProviderId | string): Family => FAMILY[id as ProviderId];
export const DEFAULT_PORT: Partial<Record<ProviderId, number>> = {
  postgresql: 5432, cockroachdb: 26257, redshift: 5439, mysql: 3306, mariadb: 3306, tidb: 4000, sqlserver: 1433, redis: 6379,
};
export const DEFAULT_DATABASE: Partial<Record<ProviderId, string>> = { postgresql: 'postgres', cockroachdb: 'defaultdb', redshift: 'dev', sqlserver: 'master', redis: '0' };
export const DEFAULT_USER: Partial<Record<ProviderId, string>> = { redis: 'default', postgresql: 'postgres', cockroachdb: 'root', redshift: 'awsuser', sqlserver: 'sa or DOMAIN\\user' };
/** The database itself can be told to refuse writes. Elsewhere only Beehive's statement check applies. */
export const NATIVE_READ_ONLY: readonly ProviderId[] = ['sqlite', 'postgresql', 'cockroachdb', 'mysql', 'mariadb'];
/** Sources that are a file on this computer rather than a server. */
export const FILE_PROVIDERS: readonly ProviderId[] = ['sqlite', 'json', 'excel', 'csv', 'parquet'];
export type SslMode = 'disable' | 'require' | 'verify-ca' | 'verify-full';

export interface ConnectionProfile {
  id: string;
  provider: ProviderId;
  name: string;
  group: string;
  color: string;
  description: string;
  favorite: boolean;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  ssl?: SslMode;
  timeoutSeconds?: number;
  /** SQLite database file. */
  file?: string;
  environment?: 'development' | 'staging' | 'production';
  /** Refuses anything that changes data until writing is unlocked for the session. */
  readOnly?: boolean;
  sslCa?: string; sslCert?: string; sslKey?: string;
  sshHost?: string; sshPort?: number; sshUser?: string; sshAuth?: 'password' | 'key'; sshKeyFile?: string;
  /** Host key the user accepted for the SSH server. */
  sshFingerprint?: string;
  /** Set only while connecting: the local end of an SSH tunnel to host:port. */
  via?: { host: string; port: number };
}

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  description: string;
  version: string;
  installed: boolean;
  problem?: string;
}

/** null is SQL NULL. Everything else travels as text so 64-bit and decimal precision survives. */
export type Cell = string | null;

export interface ResultSet {
  columns: string[];
  rows: Cell[][];
  affected: number | null;
  command: string;
  truncated: boolean;
}

export interface ExecuteResult {
  results: ResultSet[];
  durationMs: number;
  inTransaction: boolean;
}

export interface TableRef { schema: string; name: string; kind: 'table' | 'view' | 'materialized view'; }
export interface ColumnInfo { name: string; type: string; nullable: boolean; defaultValue: string | null; primaryKey: number; }
export interface IndexInfo { name: string; unique: boolean; columns: string[]; }
export interface ForeignKeyInfo { name: string; columns: string[]; refSchema: string; refTable: string; refColumns: string[]; }
export interface ConstraintInfo { name: string; type: 'check' | 'unique' | 'primary key'; definition: string; }
export interface TableDetail { columns: ColumnInfo[]; indexes: IndexInfo[]; foreignKeys: ForeignKeyInfo[]; constraints: ConstraintInfo[]; }

export interface ColumnSpec { name: string; type: string; nullable: boolean; defaultValue: string; primaryKey: boolean; }
export interface ForeignKeySpec { columns: string[]; refTable: string; refColumns: string[]; onDelete: 'NO ACTION' | 'CASCADE' | 'SET NULL' | 'RESTRICT'; }
export type SchemaChange = { schema: string; table: string } & (
  | { kind: 'createTable'; columns: ColumnSpec[]; foreignKeys: ForeignKeySpec[] }
  | { kind: 'renameTable'; newName: string }
  | { kind: 'dropTable' }
  | { kind: 'addColumn'; column: ColumnSpec }
  | { kind: 'renameColumn'; column: string; newName: string }
  | { kind: 'alterColumn'; column: ColumnSpec }
  | { kind: 'dropColumn'; column: string }
  | { kind: 'createIndex'; name: string; columns: string[]; unique: boolean }
  | { kind: 'dropIndex'; name: string }
  | { kind: 'addForeignKey'; foreignKey: ForeignKeySpec }
  | { kind: 'addConstraint'; name: string; type: 'check' | 'unique' | 'primary key'; columns: string[]; expression: string }
  | { kind: 'dropConstraint'; name: string; type: 'check' | 'unique' | 'primary key' | 'foreign key' });
export interface CompletionTable { schema: string; name: string; columns: string[]; }

export type FilterOp = '=' | '<>' | '<' | '>' | 'contains' | 'is null' | 'is not null';
export interface BrowseRequest {
  schema: string;
  table: string;
  offset: number;
  limit: number;
  sort?: { column: string; descending: boolean };
  filter?: { column: string; op: FilterOp; value: string };
}
export interface BrowseResult {
  /** Set when rows are addressed by a hidden key rather than their primary key. */
  rowKey?: string;
  rowKeys?: Cell[]; columns: ColumnInfo[]; rows: Cell[][]; hasMore: boolean; editable: boolean; }

export type RowChange =
  | { kind: 'insert'; values: Record<string, Cell> }
  | { kind: 'update'; key: Record<string, Cell>; values: Record<string, Cell> }
  | { kind: 'delete'; key: Record<string, Cell> };

export interface HistoryEntry {
  id: number;
  connectionId: string;
  connectionName: string;
  sql: string;
  startedAt: string;
  durationMs: number;
  status: 'ok' | 'error';
  error: string | null;
  favorite: boolean;
}

export interface RpcError { code: string; message: string; }

export type ExportFormat = 'csv' | 'json' | 'sql' | 'xml' | 'xlsx';
export interface ExportRequest {
  jobId: string;
  path: string;
  format: ExportFormat;
  schema: string;
  table: string;
  sort?: BrowseRequest['sort'];
  filter?: BrowseRequest['filter'];
}
export interface ImportOptions { delimiter?: string; header?: boolean; sheet?: string; }
export interface ImportPreview { columns: string[]; sheets: string[]; rows: Cell[][]; }
export interface ImportRequest {
  jobId: string;
  path: string;
  options: ImportOptions;
  schema: string;
  table: string;
  /** Target column name to source column index. */
  mapping: Record<string, number>;
  emptyAsNull: boolean;
}
export interface TransferStatus { rows: number; }
export interface DiagramTable { name: string; columns: ColumnInfo[]; foreignKeys: ForeignKeyInfo[]; }
export interface SchemaDiagram { tables: DiagramTable[]; truncated: boolean; }
export interface BackupInfo { extension: 'db' | 'dump' | 'sql'; available: boolean; reason?: string; tool?: string; }

export interface UpdateInfo { current: string; latest: string; newer: boolean; notes: string; date: string; url: string; }
export interface PlanNode { title: string; target?: string; detail?: string; rows?: number; cost?: number; warning?: string; children: PlanNode[]; }
