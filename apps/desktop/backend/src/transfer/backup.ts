/** Backup and restore. SQLite uses its own copy command; servers use their vendor's dump tools. */
import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { copyFile, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type { BackupInfo, ConnectionProfile } from '../../../../../packages/contracts/src/index';
import { BeehiveError, type Session } from '../../../../../packages/database-core/src/index';

const exe = process.platform === 'win32' ? '.exe' : '';
const isMySql = (p: ConnectionProfile) => p.provider === 'mysql' || p.provider === 'mariadb';

/** Tools are only taken from PATH and vendor install folders, never from a path the UI supplies. */
async function toolFolders() {
  const folders = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const roots = process.platform === 'win32'
    ? [['C:\\Program Files\\PostgreSQL', /./], ['C:\\Program Files', /^MariaDB/i], ['C:\\Program Files\\MySQL', /^MySQL Server/i]] as const
    : [['/usr/lib/postgresql', /./]] as const;
  for (const [root, match] of roots) {
    const names = await readdir(root).catch(() => [] as string[]);
    // Newest version first.
    for (const name of names.filter((n) => match.test(n)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) folders.push(join(root, name, 'bin'));
  }
  return folders;
}

async function find(...names: string[]) {
  const folders = await toolFolders();
  for (const name of names) for (const folder of folders) {
    const path = join(folder, name + exe);
    if (await stat(path).then((s) => s.isFile(), () => false)) return path;
  }
  return undefined;
}

async function tools(p: ConnectionProfile) {
  if (p.provider === 'postgresql') return { dump: await find('pg_dump'), restore: await find('pg_restore'), vendor: 'PostgreSQL client tools' };
  const maria = p.provider === 'mariadb';
  return {
    dump: await find(...(maria ? ['mariadb-dump', 'mysqldump'] : ['mysqldump', 'mariadb-dump'])),
    restore: await find(...(maria ? ['mariadb', 'mysql'] : ['mysql', 'mariadb'])),
    vendor: maria ? 'MariaDB client tools' : 'MySQL client tools',
  };
}

export async function backupInfo(p: ConnectionProfile): Promise<BackupInfo> {
  if (p.provider === 'cockroachdb' || p.provider === 'tidb' || p.provider === 'redshift') {
    const how = { cockroachdb: 'Use BACKUP in SQL or the cockroach CLI.', tidb: 'Use TiDB Dumpling or BR.', redshift: 'Use snapshots or UNLOAD.' }[p.provider];
    return { extension: 'sql', available: false, reason: `Backups here would not be reliable for this database. ${how}` };
  }
  if (p.provider === 'sqlite') return { extension: 'db', available: true };
  if (p.provider === 'sqlserver') return { extension: 'sql', available: false, reason: 'SQL Server writes backups on the server itself. Run BACKUP DATABASE in a query, or use SQL Server Management Studio.' };
  const extension = p.provider === 'postgresql' ? 'dump' : 'sql';
  if (!p.database) return { extension, available: false, reason: 'Set a database in the connection settings first.' };
  const found = await tools(p);
  return found.dump && found.restore ? { extension, available: true, tool: found.dump }
    : { extension, available: false, reason: `Install the ${found.vendor} on this computer. Beehive looks in PATH and the standard install folders.` };
}

function run(file: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal, input?: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { env: { ...process.env, ...env }, stdio: [input ? 'pipe' : 'ignore', 'ignore', 'pipe'], windowsHide: true, signal });
    let errors = '';
    child.stderr!.on('data', (d) => { errors = (errors + d).slice(-4000); });
    child.on('error', (e) => reject(signal.aborted ? new BeehiveError('CANCELLED', 'Cancelled') : e));
    child.on('close', (code) => (code === 0 ? resolve() : reject(signal.aborted
      ? new BeehiveError('CANCELLED', 'Cancelled') : new BeehiveError('TOOL_FAILED', errors.trim() || `The tool stopped with code ${code}`))));
    if (input) {
      child.stdin!.on('error', () => {}); // the tool's own message explains an early exit
      createReadStream(input).on('error', reject).pipe(child.stdin!);
    }
  });
}

const version = (file: string) => new Promise<string>((r) => execFile(file, ['--version'], { windowsHide: true }, (_, out) => r(out ?? '')));

/** Passwords travel in the environment, never on the command line. */
async function connectionArgs(p: ConnectionProfile, password: string | undefined, tool: string) {
  const host = p.host ?? '127.0.0.1';
  if (p.provider === 'postgresql') {
    return {
      // With a tunnel, -h still names the server for certificate checks and PGHOSTADDR routes the traffic.
      args: ['-h', host, '-p', String(p.via?.port ?? p.port ?? 5432), '-U', p.username ?? '', '-w'],
      env: {
        PGPASSWORD: password ?? '', PGSSLMODE: p.ssl ?? 'disable', ...(p.via && { PGHOSTADDR: p.via.host }),
        ...(p.sslCa && { PGSSLROOTCERT: p.sslCa }), ...(p.sslCert && { PGSSLCERT: p.sslCert }), ...(p.sslKey && { PGSSLKEY: p.sslKey }),
      },
    };
  }
  const maria = (await version(tool)).includes('MariaDB');
  const secure = !!p.ssl && p.ssl !== 'disable';
  const full = p.ssl === 'verify-full';
  if (p.via && full) throw new BeehiveError('UNSUPPORTED', 'Backup tools cannot verify the server name through an SSH tunnel. Use "verify certificate authority" for this connection.');
  const tls = !secure ? [maria ? '--skip-ssl' : '--ssl-mode=DISABLED']
    : maria ? ['--ssl', ...(full ? ['--ssl-verify-server-cert'] : [])]
      : [`--ssl-mode=${full ? 'VERIFY_IDENTITY' : p.ssl === 'verify-ca' ? 'VERIFY_CA' : 'REQUIRED'}`];
  if (secure) for (const [flag, file] of [['--ssl-ca', p.sslCa], ['--ssl-cert', p.sslCert], ['--ssl-key', p.sslKey]]) if (file) tls.push(`${flag}=${file}`);
  return {
    args: ['--no-defaults', `--host=${p.via?.host ?? host}`, `--port=${p.via?.port ?? p.port ?? 3306}`, `--user=${p.username ?? ''}`, '--protocol=TCP', '--default-character-set=utf8mb4', ...tls],
    env: { MYSQL_PWD: password ?? '' },
  };
}

function checkExtension(path: string, extension: string) {
  if (!path.toLowerCase().endsWith(`.${extension}`)) throw new BeehiveError('INVALID_INPUT', `The file name must end with .${extension}`);
}

export interface BackupContext {
  profile: ConnectionProfile;
  password?: string;
  /** Opens a new session; SQLite may be pointed at another file. */
  connect(file?: string): Promise<Session>;
}

/** Writes to a temporary file, so a failed backup never replaces a good one. */
export async function backup(ctx: BackupContext, path: string, signal: AbortSignal) {
  const { profile: p } = ctx;
  const info = await backupInfo(p);
  if (!info.available) throw new BeehiveError('UNSUPPORTED', info.reason!);
  checkExtension(path, info.extension);
  const partial = `${path}.partial`;
  await rm(partial, { force: true });
  try {
    if (p.provider === 'sqlite') {
      const session = await ctx.connect();
      const stop = () => void session.cancel();
      signal.addEventListener('abort', stop);
      try { await session.execute(`VACUUM INTO '${partial.replaceAll("'", "''")}'`, { maxRows: 1, autoCommit: true }); }
      finally { signal.removeEventListener('abort', stop); await session.close(); }
    } else {
      const { dump } = await tools(p);
      const c = await connectionArgs(p, ctx.password, dump!);
      const args = p.provider === 'postgresql'
        ? [...c.args, '--format=custom', `--file=${partial}`, p.database!]
        : [...c.args, '--single-transaction', '--routines', '--triggers', '--events', '--no-tablespaces', '--hex-blob', `--result-file=${partial}`, p.database!];
      await run(dump!, args, c.env, signal);
    }
    await rename(partial, path);
    return { bytes: (await stat(path)).size };
  } catch (e) {
    await rm(partial, { force: true });
    throw e;
  }
}

export async function restoreServer(ctx: BackupContext, path: string, signal: AbortSignal) {
  const { profile: p } = ctx;
  if (!isMySql(p) && p.provider !== 'postgresql') throw new BeehiveError('UNSUPPORTED', 'Not a server connection');
  const info = await backupInfo(p);
  if (!info.available) throw new BeehiveError('UNSUPPORTED', info.reason!);
  checkExtension(path, info.extension);
  await stat(path);
  const { restore } = await tools(p);
  const c = await connectionArgs(p, ctx.password, restore!);
  if (p.provider === 'postgresql') {
    // One transaction: the database is either fully restored or left as it was.
    await run(restore!, [...c.args, '--clean', '--if-exists', '--no-owner', '--single-transaction', '--exit-on-error', `--dbname=${p.database}`, path], c.env, signal);
  } else {
    // --binary-mode turns off client commands, so a backup file cannot run programs on this computer.
    await run(restore!, [...c.args, '--binary-mode', p.database!], c.env, signal, path);
  }
}

/** The caller must have closed every session on the file first. The old file is kept next to it. */
export async function restoreSqlite(ctx: BackupContext, path: string) {
  const file = ctx.profile.file!;
  checkExtension(path, 'db');
  const handle = await open(path);
  const header = Buffer.alloc(16);
  try { await handle.read(header, 0, 16, 0); } finally { await handle.close(); }
  if (header.toString('latin1') !== 'SQLite format 3\0') throw new BeehiveError('INVALID_FILE', 'This is not a SQLite backup');

  const staged = `${file}.restoring`;
  await copyFile(path, staged);
  try {
    const session = await ctx.connect(staged);
    try {
      const check = await session.execute('PRAGMA integrity_check', { maxRows: 1, autoCommit: true });
      if (check.results[0]?.rows[0]?.[0] !== 'ok') throw new BeehiveError('INVALID_FILE', 'The backup is damaged. Nothing was changed.');
    } finally { await session.close(); }
    const saved = `${file}.before-restore-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
    // Fold the write-ahead log into the file, so the kept copy is complete.
    const current = await ctx.connect();
    try { await current.execute('PRAGMA wal_checkpoint(TRUNCATE)', { maxRows: 1, autoCommit: true }); }
    finally { await current.close(); }
    await copyFile(file, saved);
    await rm(`${file}-wal`, { force: true });
    await rm(`${file}-shm`, { force: true });
    await rename(staged, file);
    return saved;
  } finally { await rm(staged, { force: true }); }
}
