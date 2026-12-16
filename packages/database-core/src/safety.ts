/** Decides whether SQL only reads. Used to enforce read-only connections, so it errs towards refusing. */
const STRIP = /'(?:\\.|''|[^'\\])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[(?:\]\]|[^\]])*\]|\$([A-Za-z_]*)\$[\s\S]*?\$\1\$|--[^\n]*|#[^\n]*|\/\*(?![!+])[\s\S]*?\*\//g;
const WRITES = /\b(insert|update|delete|merge|upsert|replace\s+into|drop|alter|create|truncate|rename|grant|revoke|deny|exec|execute|call|copy|vacuum|reindex|attach|detach|lock|load|do|handler|set|use|kill|shutdown|backup|restore|dbcc|bulk|into|set_config|pg_terminate_backend|pg_cancel_backend|read\s+write)\b/i;
const READ_FIRST = /^(select|with|explain|show|describe|desc|values|pragma)\b/i;
const TRANSACTION = /^(begin|commit|rollback|end)(\s+(transaction|tran|work))?$/i;

export const statements = (sql: string) => sql.replace(STRIP, ' x ').split(';').map((s) => s.trim()).filter((s) => s && s !== 'x');

export function isReadOnlySql(sql: string): boolean {
  // MySQL runs what is inside /*! */ comments.
  if (/\/\*!/.test(sql)) return false;
  return statements(sql).every((s) => {
    const body = s.replace(/^[\s(x]+/, '');
    if (TRANSACTION.test(body)) return true;
    if (!READ_FIRST.test(body) || WRITES.test(body)) return false;
    return !(/^pragma\b/i.test(body) && body.includes('='));
  });
}

const REDIS_READ = new Set(['GET', 'MGET', 'EXISTS', 'TYPE', 'TTL', 'PTTL', 'EXPIRETIME', 'PEXPIRETIME', 'KEYS', 'SCAN', 'SSCAN', 'HSCAN', 'ZSCAN', 'STRLEN', 'GETRANGE',
  'LLEN', 'LRANGE', 'LINDEX', 'LPOS', 'SCARD', 'SMEMBERS', 'SISMEMBER', 'SMISMEMBER', 'SRANDMEMBER', 'SINTER', 'SUNION', 'SDIFF', 'HGET', 'HGETALL', 'HKEYS', 'HVALS', 'HLEN',
  'HEXISTS', 'HMGET', 'HSTRLEN', 'HRANDFIELD', 'ZCARD', 'ZRANGE', 'ZRANGEBYSCORE', 'ZRANGEBYLEX', 'ZREVRANGE', 'ZREVRANGEBYSCORE', 'ZSCORE', 'ZRANK', 'ZREVRANK', 'ZCOUNT',
  'ZLEXCOUNT', 'ZMSCORE', 'XLEN', 'XRANGE', 'XREVRANGE', 'DBSIZE', 'PING', 'ECHO', 'TIME', 'LASTSAVE', 'RANDOMKEY', 'DUMP', 'BITCOUNT', 'GETBIT', 'PFCOUNT', 'GEOPOS', 'GEODIST']);
const REDIS_READ_SUB = new Set(['CONFIG GET', 'MEMORY USAGE', 'SLOWLOG GET', 'SLOWLOG LEN', 'OBJECT ENCODING', 'OBJECT FREQ', 'OBJECT IDLETIME', 'OBJECT REFCOUNT', 'XINFO STREAM', 'XINFO GROUPS', 'XINFO CONSUMERS', 'CLIENT LIST', 'CLIENT GETNAME']);

/** Redis has no read-only session setting, so a locked connection only runs commands known to leave data alone. */
export function isReadOnlyRedis(text: string): boolean {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).every((line) => {
    const [a, b] = line.split(/\s+/);
    const name = a.toUpperCase();
    if (name === 'INFO' || name === 'COMMAND') return true;
    return REDIS_READ.has(name) || REDIS_READ_SUB.has(`${name} ${(b ?? '').toUpperCase()}`);
  });
}
