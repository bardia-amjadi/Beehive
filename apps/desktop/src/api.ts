import { invoke } from '@tauri-apps/api/core';
import type {
  BrowseRequest, BrowseResult, CompletionTable, ConnectionProfile, ExecuteResult, HistoryEntry,
  ProviderInfo, RowChange, TableDetail, TableRef,
} from '../../../packages/contracts/src/index';

export type Connection = ConnectionProfile & { connected: boolean };

const call = <T,>(method: string, params: object = {}) => invoke<T>('rpc', { method, params });
export const errorText = (e: unknown) => (e as { message?: string })?.message ?? String(e);

export const api = {
  providers: () => call<ProviderInfo[]>('providers.list'),
  connections: () => call<Connection[]>('connections.list'),
  save: (profile: object, password?: string) => call<ConnectionProfile>('connections.save', { profile, password }),
  duplicate: (id: string) => call<ConnectionProfile>('connections.duplicate', { id }),
  remove: (id: string) => call('connections.delete', { id }),
  test: (profile: object, password?: string) => call('connections.test', { profile, password }),
  open: (id: string) => call('connections.open', { id }),
  close: (id: string) => call('connections.close', { id }),
  tables: (id: string) => call<TableRef[]>('schema.tables', { id }),
  table: (id: string, schema: string, table: string) => call<TableDetail>('schema.table', { id, schema, table }),
  completion: (id: string) => call<CompletionTable[]>('schema.completion', { id }),
  execute: (id: string, sql: string, options: { maxRows: number; autoCommit: boolean; historyLimit: number }) =>
    call<ExecuteResult>('query.execute', { id, sql, ...options }),
  cancel: (id: string) => call('query.cancel', { id }),
  browse: (id: string, request: BrowseRequest) => call<BrowseResult>('data.browse', { id, request }),
  apply: (id: string, schema: string, table: string, changes: RowChange[]) => call('data.apply', { id, schema, table, changes }),
  history: (search: string) => call<HistoryEntry[]>('history.list', { search }),
  favorite: (id: number, favorite: boolean) => call('history.favorite', { id, favorite }),
  clearHistory: () => call('history.clear'),
};
