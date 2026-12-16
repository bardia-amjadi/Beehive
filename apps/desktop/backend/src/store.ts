import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { PROVIDER_IDS, type ConnectionProfile, type HistoryEntry } from '../../../../packages/contracts/src/index';
import { BeehiveError } from '../../../../packages/database-core/src/index';

const FIELDS = ['provider', 'name', 'group', 'color', 'description', 'favorite', 'host', 'port',
  'database', 'username', 'ssl', 'timeoutSeconds', 'file', 'environment', 'readOnly',
  'sslCa', 'sslCert', 'sslKey', 'sshHost', 'sshPort', 'sshUser', 'sshAuth', 'sshKeyFile', 'sshFingerprint'] as const;

/** Keeps passwords written inside SQL (CREATE USER ... PASSWORD 'x') out of history. */
export const redact = (sql: string) =>
  sql.replace(/(\b(?:password|identified\s+by)\s*=?\s*)(E?'(?:[^'\\]|\\.|'')*'|\$\$[\s\S]*?\$\$)/gi, "$1'***'");

export class Store {
  private db: DatabaseSync;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(path.join(dir, 'beehive.db'));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, profile TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY, connectionId TEXT, connectionName TEXT, sql TEXT NOT NULL,
        startedAt TEXT, durationMs INTEGER, status TEXT, error TEXT, favorite INTEGER NOT NULL DEFAULT 0);
      PRAGMA user_version = 1;`);
  }

  connections(): ConnectionProfile[] {
    return (this.db.prepare('SELECT profile FROM connections').all() as { profile: string }[])
      .map((r) => JSON.parse(r.profile) as ConnectionProfile)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  connection(id: string) {
    const found = this.connections().find((c) => c.id === id);
    if (!found) throw new BeehiveError('NOT_FOUND', 'Saved connection not found');
    return found;
  }

  /** Copies only known fields, so a password can never be written here. */
  clean(input: any): ConnectionProfile {
    const out: any = { id: typeof input?.id === 'string' && input.id ? input.id : randomUUID() };
    for (const f of FIELDS) if (input?.[f] !== undefined) out[f] = input[f];
    if (!out.name?.trim()) throw new BeehiveError('INVALID_INPUT', 'Give the connection a name');
    if (!PROVIDER_IDS.includes(out.provider)) throw new BeehiveError('INVALID_INPUT', 'Unknown provider');
    if (out.port !== undefined && !(Number.isInteger(out.port) && out.port > 0 && out.port < 65536)) {
      throw new BeehiveError('INVALID_INPUT', 'Port must be between 1 and 65535');
    }
    return out;
  }

  save(input: unknown) {
    const profile = this.clean(input);
    this.db.prepare('INSERT INTO connections VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET profile = excluded.profile')
      .run(profile.id, JSON.stringify(profile));
    return profile;
  }

  remove(id: string) { this.db.prepare('DELETE FROM connections WHERE id = ?').run(id); }

  addHistory(e: Omit<HistoryEntry, 'id' | 'favorite'>, keep: number) {
    this.db.prepare(`INSERT INTO history (connectionId, connectionName, sql, startedAt, durationMs, status, error)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(e.connectionId, e.connectionName, redact(e.sql), e.startedAt, e.durationMs, e.status, e.error);
    this.db.prepare(`DELETE FROM history WHERE favorite = 0 AND id NOT IN
                     (SELECT id FROM history ORDER BY id DESC LIMIT ?)`).run(Math.max(keep, 0));
  }

  history(search = ''): HistoryEntry[] {
    return (this.db.prepare(`SELECT * FROM history WHERE instr(lower(sql), lower(?)) > 0 ORDER BY id DESC LIMIT 200`)
      .all(search) as any[]).map((r) => ({ ...r, favorite: !!r.favorite }));
  }

  favorite(id: number, value: boolean) { this.db.prepare('UPDATE history SET favorite = ? WHERE id = ?').run(value ? 1 : 0, id); }
  clearHistory() { this.db.exec('DELETE FROM history WHERE favorite = 0'); }
}
