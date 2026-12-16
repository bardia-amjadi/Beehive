import type { ColumnSpec, ForeignKeySpec, SchemaChange } from '../../contracts/src/index';
import { BeehiveError } from './index';

export type DdlFlavor = 'sqlite' | 'postgresql' | 'mysql' | 'sqlserver';

const invalid = (message: string) => new BeehiveError('INVALID_INPUT', message);

/** Types, defaults and check expressions are SQL written by the user. Refuse anything that could end the statement. */
function fragment(text: string, what: string) {
  const bare = text.replace(/'(?:[^'\\]|\\.|'')*'/g, "''");
  if (/;|--|\/\*/.test(bare) || (bare.match(/'/g)?.length ?? 0) % 2) throw invalid(`${what} cannot contain ";" or comments`);
  let depth = 0;
  for (const ch of bare) { depth += ch === '(' ? 1 : ch === ')' ? -1 : 0; if (depth < 0) break; }
  if (depth) throw invalid(`${what} has unbalanced parentheses`);
  return text.trim();
}

export function buildDdl(flavor: DdlFlavor, change: SchemaChange): string[] {
  const q = (name: string) => {
    if (!name?.trim()) throw invalid('A name is required');
    const mark = flavor === 'mysql' ? '`' : '"';
    return `${mark}${name.replaceAll(mark, mark + mark)}${mark}`;
  };
  const table = `${q(change.schema)}.${q(change.table)}`;
  const list = (names: string[]) => {
    if (!names.length) throw invalid('Choose at least one column');
    return names.map(q).join(', ');
  };
  const column = (c: ColumnSpec) => {
    const type = fragment(c.type, 'Data type');
    if (!type) throw invalid(`Column ${c.name} needs a data type`);
    const value = fragment(c.defaultValue ?? '', 'Default');
    return `${q(c.name)} ${type}${c.nullable && !c.primaryKey ? '' : ' NOT NULL'}${value ? ` DEFAULT ${value}` : ''}`;
  };
  const foreignKey = (f: ForeignKeySpec) => {
    if (f.columns.length !== f.refColumns.length) throw invalid('Foreign key columns do not match');
    if (!['NO ACTION', 'CASCADE', 'SET NULL', 'RESTRICT'].includes(f.onDelete)) throw invalid('Unknown ON DELETE action');
    // SQLite does not allow a schema name on the referenced table.
    const target = flavor === 'sqlite' ? q(f.refTable) : `${q(change.schema)}.${q(f.refTable)}`;
    // SQL Server has no RESTRICT; NO ACTION refuses the delete in the same way.
    const onDelete = flavor === 'sqlserver' && f.onDelete === 'RESTRICT' ? 'NO ACTION' : f.onDelete;
    return `FOREIGN KEY (${list(f.columns)}) REFERENCES ${target} (${list(f.refColumns)}) ON DELETE ${onDelete}`;
  };
  const unsupported = () => new BeehiveError('UNSUPPORTED', 'SQLite cannot make this change to an existing table');
  const alter = `ALTER TABLE ${table}`;

  /** sp_rename takes names as strings. */
  const literal = (text: string) => `N'${text.replaceAll("'", "''")}'`;
  if (flavor === 'sqlserver') {
    switch (change.kind) {
      case 'renameTable': q(change.newName); return [`EXEC sp_rename ${literal(table)}, ${literal(change.newName)}`];
      case 'renameColumn': q(change.newName); return [`EXEC sp_rename ${literal(`${table}.${q(change.column)}`)}, ${literal(change.newName)}, N'COLUMN'`];
      case 'addColumn': return [`${alter} ADD ${column(change.column)}`];
      case 'alterColumn': {
        const c = change.column;
        const value = fragment(c.defaultValue, 'Default');
        return [`${alter} ALTER COLUMN ${q(c.name)} ${fragment(c.type, 'Data type')} ${c.nullable ? 'NULL' : 'NOT NULL'}`,
          ...(value ? [`${alter} ADD DEFAULT ${value} FOR ${q(c.name)}`] : [])];
      }
      case 'dropIndex': return [`DROP INDEX ${q(change.name)} ON ${table}`];
      case 'dropConstraint': return [`${alter} DROP CONSTRAINT ${q(change.name)}`];
    }
  }
  switch (change.kind) {
    case 'createTable': {
      if (!change.columns.length) throw invalid('Add at least one column');
      const keys = change.columns.filter((c) => c.primaryKey).map((c) => c.name);
      const parts = [
        ...change.columns.map(column),
        ...(keys.length ? [`PRIMARY KEY (${list(keys)})`] : []),
        ...change.foreignKeys.map(foreignKey),
      ];
      return [`CREATE TABLE ${table} (\n  ${parts.join(',\n  ')}\n)`];
    }
    case 'renameTable': return [`${alter} RENAME TO ${q(change.newName)}`];
    case 'dropTable': return [`DROP TABLE ${table}`];
    case 'addColumn': return [`${alter} ADD COLUMN ${column(change.column)}`];
    case 'renameColumn': return [`${alter} RENAME COLUMN ${q(change.column)} TO ${q(change.newName)}`];
    case 'dropColumn': return [`${alter} DROP COLUMN ${q(change.column)}`];
    case 'alterColumn': {
      const c = change.column;
      if (flavor === 'sqlite') throw unsupported();
      if (flavor === 'mysql') return [`${alter} MODIFY COLUMN ${column(c)}`];
      const type = fragment(c.type, 'Data type');
      const value = fragment(c.defaultValue, 'Default');
      const col = `${alter} ALTER COLUMN ${q(c.name)}`;
      return [
        `${col} TYPE ${type} USING ${q(c.name)}::${type}`,
        `${col} ${c.nullable ? 'DROP' : 'SET'} NOT NULL`,
        `${col} ${value ? `SET DEFAULT ${value}` : 'DROP DEFAULT'}`,
      ];
    }
    case 'createIndex': {
      const unique = change.unique ? 'UNIQUE ' : '';
      // SQLite qualifies the index name, the others qualify the table.
      return flavor === 'sqlite'
        ? [`CREATE ${unique}INDEX ${q(change.schema)}.${q(change.name)} ON ${q(change.table)} (${list(change.columns)})`]
        : [`CREATE ${unique}INDEX ${q(change.name)} ON ${table} (${list(change.columns)})`];
    }
    case 'dropIndex':
      return flavor === 'mysql' ? [`DROP INDEX ${q(change.name)} ON ${table}`] : [`DROP INDEX ${q(change.schema)}.${q(change.name)}`];
    case 'addForeignKey':
      if (flavor === 'sqlite') throw unsupported();
      return [`${alter} ADD ${foreignKey(change.foreignKey)}`];
    case 'addConstraint': {
      if (flavor === 'sqlite') throw unsupported();
      const body = change.type === 'check' ? `CHECK (${fragment(change.expression, 'Check expression') || (() => { throw invalid('Write the check expression'); })()})`
        : `${change.type.toUpperCase()} (${list(change.columns)})`;
      return [`${alter} ADD ${change.name ? `CONSTRAINT ${q(change.name)} ` : ''}${body}`];
    }
    case 'dropConstraint': {
      if (flavor === 'sqlite') throw unsupported();
      if (flavor === 'postgresql') return [`${alter} DROP CONSTRAINT ${q(change.name)}`];
      const word = { 'foreign key': 'FOREIGN KEY', 'primary key': 'PRIMARY KEY', unique: 'INDEX', check: 'CONSTRAINT' }[change.type];
      return [`${alter} DROP ${word}${change.type === 'primary key' ? '' : ` ${q(change.name)}`}`];
    }
  }
}
