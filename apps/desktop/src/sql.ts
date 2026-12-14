import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import type { ProviderId } from '../../../packages/contracts/src/index';
import { contextAt, fromHistory, suggest, type SchemaTable } from './suggest';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

export interface EditorSchema { provider: ProviderId; tables: SchemaTable[]; history: string[]; }

/** Live schema metadata and recent queries of the connection behind each editor model. */
export const schemas = new Map<string, EditorSchema>();

monaco.languages.registerCompletionItemProvider('sql', {
  triggerCharacters: ['.', ' '],
  provideCompletionItems(model, position, trigger) {
    const entry = schemas.get(model.uri.toString());
    const offset = model.getOffsetAt(position);
    const text = model.getValue();
    // A space only opens the list where a name is clearly expected next.
    if (trigger.triggerCharacter === ' ' && !['table', 'on'].includes(contextAt(text.slice(0, offset)))) return { suggestions: [] };
    const word = model.getWordUntilPosition(position);
    const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
    const K = monaco.languages.CompletionItemKind;
    const kinds = { keyword: K.Keyword, table: K.Struct, column: K.Field, function: K.Function, snippet: K.Snippet, join: K.Reference };
    return {
      suggestions: suggest(text, offset, entry?.tables ?? [], entry?.provider ?? 'sqlite').map((s, i) => ({
        // Keeps the order suggest() chose, such as columns as the table defines them.
        label: s.label, kind: kinds[s.kind], insertText: s.insert, detail: s.kind === 'join' ? undefined : s.detail, range, sortText: `${s.group}${String(i).padStart(5, '0')}`,
        insertTextRules: s.snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
      })),
    };
  },
});

/** Grey "ghost" text that finishes a query run before; Tab accepts it. */
monaco.languages.registerInlineCompletionsProvider('sql', {
  provideInlineCompletions(model, position) {
    const entry = schemas.get(model.uri.toString());
    const atEnd = model.getValueLength() === model.getOffsetAt(position);
    const rest = entry && atEnd ? fromHistory(model.getValue(), entry.history) : null;
    return { items: rest ? [{ insertText: rest, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] : [] };
  },
  disposeInlineCompletions() {},
});

/** Statements that lose data or structure, so the UI can ask before running them. */
export function destructive(sql: string) {
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
    .split(';').map((s) => s.trim())
    .filter((s) => /^(drop|truncate|alter)\b/i.test(s) || (/^(delete|update)\b/i.test(s) && !/\bwhere\b/i.test(s)));
}

/** Editor colours matched to the application palette. */
for (const [name, base, c] of [
  ['beehive-dark', 'vs-dark', { bg: '#161922', line: '#1d2130', num: '#5d667d', kw: 'f2b134', str: '93d6a4', nr: '7cc4ff', cm: '6b7490', sel: '#3a4466' }],
  ['beehive-light', 'vs', { bg: '#ffffff', line: '#f4f5f9', num: '#99a0b3', kw: '9a6200', str: '1f7a45', nr: '1d5fbf', cm: '7b8296', sel: '#cfdcff' }],
] as const) {
  monaco.editor.defineTheme(name, {
    base, inherit: true,
    rules: [
      { token: 'keyword', foreground: c.kw }, { token: 'string', foreground: c.str }, { token: 'string.sql', foreground: c.str },
      { token: 'number', foreground: c.nr }, { token: 'operator.sql', foreground: c.kw }, { token: 'predefined', foreground: c.nr }, { token: 'predefined.sql', foreground: c.nr }, { token: 'comment', foreground: c.cm, fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': c.bg, 'editorSuggestWidget.background': c.line, 'editorSuggestWidget.border': c.sel,
      'editorSuggestWidget.selectedBackground': c.sel, 'editorSuggestWidget.highlightForeground': `#${c.kw}`, 'editorSuggestWidget.focusHighlightForeground': `#${c.kw}`, 'editor.lineHighlightBackground': c.line, 'editorLineNumber.foreground': c.num, 'editorSuggestWidget.selectedForeground': base === 'vs' ? '#1a1d27' : '#ffffff',
      'editor.selectionBackground': c.sel,
    },
  });
}

export { monaco };
