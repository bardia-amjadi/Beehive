/** Redis: keys appear as one table, and the editor runs Redis commands. */
import { Redis } from 'ioredis';
import type { BrowseRequest, BrowseResult, Cell, ColumnInfo, ResultSet, RowChange, TableDetail, TableRef } from '../../../packages/contracts/src/index';
import { BeehiveError, type ExecuteOptions, type Provider, type Session } from '../../../packages/database-core/src/index';
import { tlsOptions } from '../../../packages/database-core/src/tls';

const SCAN_LIMIT = 20000;       // keys looked at for one page
const COLLECTION_LIMIT = 1000;  // elements shown, and the most that can be edited as one value
const TYPES = ['string', 'hash', 'list', 'set', 'zset'] as const;
const COLUMNS: ColumnInfo[] = [
  { name: 'key', type: 'text', nullable: false, defaultValue: null, primaryKey: 1 },
  { name: 'type', type: 'text', nullable: false, defaultValue: null, primaryKey: 0 },
  { name: 'ttl', type: 'integer', nullable: true, defaultValue: null, primaryKey: 0 },
  { name: 'value', type: 'text', nullable: true, defaultValue: null, primaryKey: 0 },
];
/** Commands that would block the connection or change which database it points at. */
const REFUSED = new Set(['SELECT', 'SUBSCRIBE', 'PSUBSCRIBE', 'SSUBSCRIBE', 'MONITOR', 'BLPOP', 'BRPOP', 'BLMOVE', 'BRPOPLPUSH', 'BZPOPMIN', 'BZPOPMAX', 'BLMPOP', 'BZMPOP', 'AUTH', 'HELLO', 'QUIT', 'RESET']);

/** Splits a command line like a shell would: spaces separate words, quotes group them. */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  let word = '', open = false, quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"' && i + 1 < line.length) {
        const n = line[++i];
        word += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
      } else if (c === quote) quote = '';
      else word += c;
    } else if (c === '"' || c === "'") { quote = c; open = true; }
    else if (/\s/.test(c)) { if (word || open) out.push(word); word = ''; open = false; }
    else { word += c; open = true; }
  }
  if (quote) throw new BeehiveError('SYNTAX', 'A quoted value is never closed');
  if (word || open) out.push(word);
  return out;
}

const cell = (v: unknown): Cell => (v === null || v === undefined ? null : Array.isArray(v) ? JSON.stringify(v) : String(v));
const num = (v: unknown) => Number(v);
const glob = (s: string) => s.replace(/[\\*?[\]]/g, '\\$&');
const fail = (e: any) => new BeehiveError('DATABASE_ERROR', String(e?.message ?? e).replace(/^ERR /, ''));

class RedisSession implements Session {
  constructor(private r: Redis, private db: number) {}
  private get schema() { return `db${this.db}`; }
  private check(schema: string, table: string) {
    if (schema !== this.schema || table !== 'keys') throw new BeehiveError('NOT_FOUND', 'Unknown table');
  }

  async listTables(): Promise<TableRef[]> { return [{ schema: this.schema, name: 'keys', kind: 'table' }]; }
  async describeTable(schema: string, table: string): Promise<TableDetail> {
    this.check(schema, table);
    return { columns: COLUMNS, indexes: [], foreignKeys: [], constraints: [] };
  }
  async completion() { return [{ schema: this.schema, name: 'keys', columns: COLUMNS.map((c) => c.name) }]; }
  async cancel() { /* commands that block are refused, so there is nothing long to stop */ }
  async close() { this.r.disconnect(); }
  async applyDdl(): Promise<void> { throw new BeehiveError('UNSUPPORTED', 'Redis has no schema to change'); }

  async execute(text: string, _: ExecuteOptions) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    if (!lines.length) throw new BeehiveError('INVALID_INPUT', 'Type a Redis command, such as GET key or KEYS user:*');
    const results: ResultSet[] = [];
    for (const line of lines) {
      const [name, ...args] = tokenize(line);
      if (!name) continue;
      const command = name.toUpperCase();
      if (REFUSED.has(command)) throw new BeehiveError('UNSUPPORTED', `${command} is not available here. It blocks the connection or changes the selected database.`);
      let reply: unknown;
      try { reply = await this.r.call(command, ...args); } catch (e) { throw fail(e); }
      const rows: Cell[][] = Array.isArray(reply) ? reply.slice(0, 10000).map((v) => [cell(v)]) : [[cell(reply)]];
      results.push({ columns: ['result'], rows, affected: null, command: command, truncated: Array.isArray(reply) && reply.length > 10000 });
    }
    return { results, inTransaction: false };
  }

  /** One value, in the form shown in the grid. */
  private async valueOf(key: string, type: string): Promise<Cell> {
    const r = this.r;
    switch (type) {
      case 'string': return await r.get(key);
      case 'hash': return JSON.stringify(await r.hgetall(key));
      case 'list': return JSON.stringify(await r.lrange(key, 0, COLLECTION_LIMIT - 1));
      case 'set': return JSON.stringify((await r.sscan(key, 0, 'COUNT', COLLECTION_LIMIT))[1].slice(0, COLLECTION_LIMIT).sort());
      case 'zset': {
        const flat = await r.zrange(key, 0, COLLECTION_LIMIT - 1, 'WITHSCORES');
        const out: Record<string, number> = {};
        for (let i = 0; i < flat.length; i += 2) out[flat[i]] = Number(flat[i + 1]);
        return JSON.stringify(out);
      }
      case 'stream': return JSON.stringify((await r.xrange(key, '-', '+', 'COUNT', 100)).map(([id, f]) => ({ id, fields: f })));
      default: return null;
    }
  }

  async browse(req: BrowseRequest): Promise<BrowseResult> {
    this.check(req.schema, req.table);
    const { filter, sort } = req;
    const wide = (c?: string) => c === 'type' || c === 'ttl';
    if (filter && !['key', 'type', 'ttl'].includes(filter.column)) throw new BeehiveError('INVALID_INPUT', 'Filter by key, type or ttl. Values cannot be searched here.');
    if (sort?.column === 'value') throw new BeehiveError('INVALID_INPUT', 'Sort by key, type or ttl');
    let pattern = '*';
    if (filter?.column === 'key') {
      if (filter.op === 'contains') pattern = `*${glob(filter.value)}*`;
      else if (filter.op === '=') pattern = glob(filter.value);
      else if (!['is null', 'is not null'].includes(filter.op)) throw new BeehiveError('INVALID_INPUT', 'Filter keys with "contains" or "="');
    }
    let keys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await this.r.scan(cursor, 'MATCH', pattern, 'COUNT', 1000);
      keys.push(...batch); cursor = next;
    } while (cursor !== '0' && keys.length < SCAN_LIMIT);
    keys = [...new Set(keys)].slice(0, SCAN_LIMIT);

    const info = new Map<string, { type: string; ttl: number }>();
    const load = async (list: string[]) => {
      const p = this.r.pipeline();
      list.forEach((k) => { p.type(k); p.ttl(k); });
      const out = (await p.exec()) ?? [];
      list.forEach((k, i) => info.set(k, { type: String(out[i * 2][1]), ttl: num(out[i * 2 + 1][1]) }));
    };
    if (wide(filter?.column) || wide(sort?.column)) {
      await load(keys);
      keys = keys.filter((k) => info.get(k)!.type !== 'none');
      if (filter && wide(filter.column)) {
        const get = (k: string) => (filter.column === 'type' ? info.get(k)!.type : info.get(k)!.ttl);
        const v = filter.column === 'type' ? filter.value : Number(filter.value);
        keys = keys.filter((k) => {
          const x = get(k);
          switch (filter.op) {
            case '=': return x === v; case '<>': return x !== v; case '<': return x < v; case '>': return x > v;
            case 'is null': return filter.column === 'ttl' && x === -1; case 'is not null': return filter.column === 'ttl' && x !== -1;
            default: return String(x).includes(filter.value);
          }
        });
      }
    }
    const by = sort && sort.column !== 'key' ? (k: string) => info.get(k)![sort.column as 'type'] : (k: string) => k;
    const dir = sort?.descending ? -1 : 1;
    keys.sort((a, b) => { const x = by(a), y = by(b); return (x < y ? -1 : x > y ? 1 : a < b ? -1 : 1) * dir; });

    const offset = Math.max(0, Math.trunc(req.offset) || 0), limit = Math.min(Math.max(Math.trunc(req.limit) || 100, 1), 1000);
    const page = keys.slice(offset, offset + limit);
    await load(page.filter((k) => !info.has(k)));
    const rows: Cell[][] = [];
    for (const k of page) {
      const { type, ttl } = info.get(k)!;
      rows.push([k, type, ttl === -1 ? null : String(ttl), await this.valueOf(k, type)]);
    }
    return { columns: COLUMNS, rows, hasMore: keys.length > offset + limit, editable: true };
  }

  /** Parses an edited value for one type, refusing anything that would lose data. */
  private parse(type: string, text: string): unknown {
    const bad = (what: string) => new BeehiveError('INVALID_INPUT', `A ${type} value must be ${what}`);
    if (type === 'string') return text;
    let v: unknown;
    try { v = JSON.parse(text); } catch { throw bad(type === 'hash' || type === 'zset' ? 'a JSON object' : 'a JSON array'); }
    const empty = new BeehiveError('INVALID_INPUT', 'Redis cannot keep an empty collection. Delete the key instead.');
    if (type === 'hash' || type === 'zset') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('a JSON object');
      const entries = Object.entries(v as Record<string, unknown>);
      if (!entries.length) throw empty;
      if (type === 'zset' && entries.some(([, s]) => typeof s !== 'number' || Number.isNaN(s))) throw bad('an object of member names and numeric scores');
      return entries.map(([k, x]) => [k, type === 'hash' ? (typeof x === 'string' ? x : JSON.stringify(x)) : x]);
    }
    if (!Array.isArray(v)) throw bad('a JSON array');
    if (!v.length) throw empty;
    return v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
  }

  async applyChanges(schema: string, table: string, changes: RowChange[]) {
    this.check(schema, table);
    const batch = this.r.multi();
    const taken = new Set<string>();
    for (const change of changes) {
      const key = String(change.kind === 'insert' ? change.values.key ?? '' : change.key.key ?? '');
      if (change.kind === 'insert') {
        if (!key) throw new BeehiveError('INVALID_INPUT', 'A new key needs a name');
        if (taken.has(key) || await this.r.exists(key)) throw new BeehiveError('INVALID_INPUT', `${key} already exists`);
        taken.add(key);
        const type = String(change.values.type || 'string');
        if (!(TYPES as readonly string[]).includes(type)) throw new BeehiveError('INVALID_INPUT', `Type must be one of ${TYPES.join(', ')}`);
        this.write(batch, key, type, String(change.values.value ?? ''));
        this.expire(batch, key, change.values.ttl);
        continue;
      }
      if (change.kind === 'delete') { batch.del(key); continue; }
      const type = await this.r.type(key);
      if (type === 'none') throw new BeehiveError('NOT_FOUND', `${key} no longer exists. Refresh and try again.`);
      const v = change.values;
      if (v.type !== undefined && v.type !== type) throw new BeehiveError('INVALID_INPUT', 'A key cannot change type. Delete it and add it again.');
      if (v.value !== undefined) {
        if (!(TYPES as readonly string[]).includes(type)) throw new BeehiveError('UNSUPPORTED', `${type} values cannot be edited here`);
        if (type !== 'string') {
          const size = await ({ hash: () => this.r.hlen(key), list: () => this.r.llen(key), set: () => this.r.scard(key), zset: () => this.r.zcard(key) } as Record<string, () => Promise<number>>)[type]();
          if (size > COLLECTION_LIMIT) throw new BeehiveError('UNSUPPORTED', `${key} has ${size} elements. Only the first ${COLLECTION_LIMIT} are shown, so it cannot be edited as one value. Use commands instead.`);
        }
        const ttl = await this.r.pttl(key);
        this.write(batch, key, type, String(v.value ?? ''), type === 'string');
        if (type !== 'string' && ttl > 0) batch.pexpire(key, ttl);
      }
      if (v.ttl !== undefined) this.expire(batch, key, v.ttl);
      if (v.key !== undefined && String(v.key) !== key) {
        if (!v.key) throw new BeehiveError('INVALID_INPUT', 'A key needs a name');
        if (await this.r.exists(String(v.key))) throw new BeehiveError('INVALID_INPUT', `${v.key} already exists`);
        batch.rename(key, String(v.key));
      }
    }
    const out = (await batch.exec()) ?? [];
    const failed = out.find(([e]) => e);
    if (failed) throw fail(failed[0]);
  }

  private write(batch: ReturnType<Redis['multi']>, key: string, type: string, text: string, keepTtl = false) {
    const value = this.parse(type, text);
    if (type === 'string') { if (keepTtl) batch.set(key, value as string, 'KEEPTTL'); else batch.set(key, value as string); return; }
    batch.del(key);
    const pairs = value as unknown[];
    if (type === 'hash') batch.hset(key, ...(pairs as [string, string][]).flat());
    else if (type === 'zset') batch.zadd(key, ...(pairs as [string, number][]).flatMap(([m, s]) => [s, m]));
    else if (type === 'list') batch.rpush(key, ...(pairs as string[]));
    else batch.sadd(key, ...(pairs as string[]));
  }

  private expire(batch: ReturnType<Redis['multi']>, key: string, ttl: Cell | undefined) {
    if (ttl === undefined) return;
    if (ttl === null || ttl === '' || ttl === '-1') { batch.persist(key); return; }
    if (!/^\d+$/.test(String(ttl))) throw new BeehiveError('INVALID_INPUT', 'ttl is a number of seconds, or empty for no expiry');
    batch.expire(key, Number(ttl));
  }
}

export const provider: Provider = {
  async connect(profile, password) {
    const db = profile.database ? Number(profile.database) : 0;
    if (!Number.isInteger(db) || db < 0 || db > 255) throw new BeehiveError('INVALID_INPUT', 'The database is a number, usually 0 to 15');
    const tls = tlsOptions(profile);
    const r = new Redis({
      host: profile.via?.host ?? profile.host ?? 'localhost', port: profile.via?.port ?? profile.port ?? 6379, db,
      username: profile.username || undefined, password: password || undefined,
      tls: tls ? { ...tls, servername: profile.host } : undefined,
      connectTimeout: (profile.timeoutSeconds ?? 15) * 1000, lazyConnect: true, retryStrategy: () => null, maxRetriesPerRequest: 1,
    });
    r.on('error', () => {}); // failures are reported by the call that hit them
    try { await r.connect(); await r.ping(); }
    catch (e: any) { r.disconnect(); throw new BeehiveError('CONNECTION_FAILED', String(e.message ?? e).replace(/^ERR /, '')); }
    return new RedisSession(r, db);
  },
};
