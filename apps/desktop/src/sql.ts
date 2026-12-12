import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import type { CompletionTable } from '../../../packages/contracts/src/index';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

const KEYWORDS = ('SELECT FROM WHERE JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER HAVING LIMIT OFFSET INSERT INTO VALUES UPDATE SET DELETE '
  + 'CREATE TABLE VIEW INDEX ALTER DROP ADD COLUMN PRIMARY KEY FOREIGN REFERENCES AND OR NOT NULL IS IN LIKE BETWEEN DISTINCT AS UNION ALL '
  + 'CASE WHEN THEN ELSE END BEGIN COMMIT ROLLBACK WITH COUNT SUM AVG MIN MAX EXPLAIN').split(' ');

/** Live schema metadata of the connection behind each editor model. */
export const schemas = new Map<string, CompletionTable[]>();

const ident = (name: string) => (/^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`);

monaco.languages.registerCompletionItemProvider('sql', {
  triggerCharacters: ['.'],
  provideCompletionItems(model, position) {
    const tables = schemas.get(model.uri.toString()) ?? [];
    const word = model.getWordUntilPosition(position);
    const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
    const item = (label: string, kind: monaco.languages.CompletionItemKind, insertText: string, detail?: string) =>
      ({ label, kind, insertText, detail, range });
    const K = monaco.languages.CompletionItemKind;

    const before = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
    const qualifier = /(\w+)\.$/.exec(before)?.[1]?.toLowerCase();
    if (qualifier) {
      // "schema." lists tables; "table." or "alias." lists columns.
      const inSchema = tables.filter((t) => t.schema.toLowerCase() === qualifier);
      if (inSchema.length) return { suggestions: inSchema.map((t) => item(t.name, K.Struct, ident(t.name))) };
      const alias = new RegExp(`(?:from|join|update)\\s+(?:\\w+\\.)?(\\w+)\\s+(?:as\\s+)?${qualifier}\\b`, 'i').exec(model.getValue())?.[1];
      const name = (alias ?? qualifier).toLowerCase();
      return { suggestions: tables.filter((t) => t.name.toLowerCase() === name).flatMap((t) => t.columns.map((c) => item(c, K.Field, ident(c), t.name))) };
    }
    const text = model.getValue().toLowerCase();
    const mentioned = tables.filter((t) => new RegExp(`\\b${t.name.toLowerCase().replace(/[^\w]/g, '.')}\\b`).test(text));
    return {
      suggestions: [
        ...KEYWORDS.map((k) => item(k, K.Keyword, k)),
        ...tables.map((t) => item(t.name, K.Struct, ident(t.name), t.schema)),
        ...mentioned.flatMap((t) => t.columns.map((c) => item(c, K.Field, ident(c), t.name))),
      ],
    };
  },
});

/** Statements that lose data or structure, so the UI can ask before running them. */
export function destructive(sql: string) {
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
    .split(';').map((s) => s.trim())
    .filter((s) => /^(drop|truncate|alter)\b/i.test(s) || (/^(delete|update)\b/i.test(s) && !/\bwhere\b/i.test(s)));
}

export { monaco };
