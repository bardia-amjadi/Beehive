import type { Cell } from '../../contracts/src/index';

export interface FileTable { name: string; columns: string[]; rows: Cell[][]; }

/** Edits to one table. Row and column numbers are positions in the loaded FileTable. */
export interface TableChange {
  table: number;
  updated: Map<number, Map<number, Cell>>;
  deleted: Set<number>;
  inserted: Cell[][];
}

/** A parsed data file that can be written back with edits, leaving everything else alone. */
export interface FileDocument {
  tables: FileTable[];
  write(changes: TableChange[]): Uint8Array;
}
