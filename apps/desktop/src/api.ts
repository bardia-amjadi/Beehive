import { invoke } from '@tauri-apps/api/core';
import type {
  BrowseRequest, BrowseResult, CompletionTable, ConnectionProfile, ExecuteResult, HistoryEntry,
  ProviderInfo, RowChange, Cell, ExportFormat, ExportRequest, ImportOptions, ImportPreview, ImportRequest, TransferStatus, SchemaDiagram, BackupInfo, UpdateInfo, PlanNode, SchemaChange, TableDetail, TableRef,
} from '../../../packages/contracts/src/index';

export type Connection = ConnectionProfile & { connected: boolean; locked: boolean };

const call = <T,>(method: string, params: object = {}) => invoke<T>('rpc', { method, params });
export const errorText = (e: unknown) => (e as { message?: string })?.message ?? String(e);

export const api = {
  checkUpdate: (current: string) => call<UpdateInfo>('update.check', { current }),
  openRelease: (url: string) => call('update.open', { url }),
  providers: () => call<ProviderInfo[]>('providers.list'),
  connections: () => call<Connection[]>('connections.list'),
  save: (profile: object, password?: string, sshSecret?: string) => call<ConnectionProfile>('connections.save', { profile, password, sshSecret }),
  duplicate: (id: string) => call<ConnectionProfile>('connections.duplicate', { id }),
  remove: (id: string) => call('connections.delete', { id }),
  test: (profile: object, password?: string, sshSecret?: string) => call('connections.test', { profile, password, sshSecret }),
  open: (id: string) => call('connections.open', { id }),
  close: (id: string) => call('connections.close', { id }),
  tables: (id: string) => call<TableRef[]>('schema.tables', { id }),
  table: (id: string, schema: string, table: string) => call<TableDetail>('schema.table', { id, schema, table }),
  backupInfo: (id: string) => call<BackupInfo>('backup.info', { id }),
  runBackup: (id: string, path: string, jobId: string) => call<{ bytes: number }>('backup.run', { id, path, jobId }),
  restoreBackup: (id: string, path: string, jobId: string) => call<{ previous?: string }>('backup.restore', { id, path, jobId }),
  diagram: (id: string, schema: string) => call<SchemaDiagram>('schema.diagram', { id, schema }),
  writeSvg: (path: string, content: string) => call('files.writeSvg', { path, content }),
  preview: (id: string, change: SchemaChange) => call<string[]>('schema.preview', { id, change }),
  alter: (id: string, change: SchemaChange) => call('schema.apply', { id, change }),
  completion: (id: string) => call<CompletionTable[]>('schema.completion', { id }),
  execute: (id: string, sql: string, options: { maxRows: number; autoCommit: boolean; historyLimit: number }) =>
    call<ExecuteResult>('query.execute', { id, sql, ...options }),
  plan: (id: string, sql: string) => call<PlanNode>('query.plan', { id, sql }),
  setLocked: (id: string, locked: boolean) => call('connections.lock', { id, locked }),
  cancel: (id: string) => call('query.cancel', { id }),
  browse: (id: string, request: BrowseRequest) => call<BrowseResult>('data.browse', { id, request }),
  apply: (id: string, schema: string, table: string, changes: RowChange[]) => call('data.apply', { id, schema, table, changes }),
  exportTable: (id: string, request: ExportRequest) => call<{ rows: number }>('transfer.export', { id, request }),
  exportRows: (path: string, format: ExportFormat, columns: string[], rows: Cell[][]) => call<{ rows: number }>('transfer.exportRows', { path, format, columns, rows }),
  previewImport: (path: string, options: ImportOptions) => call<ImportPreview>('transfer.preview', { path, options }),
  importTable: (id: string, request: ImportRequest) => call<{ rows: number }>('transfer.import', { id, request }),
  transferStatus: (jobId: string) => call<TransferStatus | null>('transfer.status', { jobId }),
  cancelTransfer: (jobId: string) => call('transfer.cancel', { jobId }),
  history: (search: string) => call<HistoryEntry[]>('history.list', { search }),
  favorite: (id: number, favorite: boolean) => call('history.favorite', { id, favorite }),
  clearHistory: () => call('history.clear'),
};
