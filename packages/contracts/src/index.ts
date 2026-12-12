/** Types shared by the UI, the backend sidecar and every provider. */
export type ProviderId = 'sqlite' | 'postgresql';
export type SslMode = 'disable' | 'require' | 'verify-full';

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
export interface TableDetail { columns: ColumnInfo[]; indexes: IndexInfo[]; foreignKeys: ForeignKeyInfo[]; }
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
export interface BrowseResult { columns: ColumnInfo[]; rows: Cell[][]; hasMore: boolean; editable: boolean; }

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
