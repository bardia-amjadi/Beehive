import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';

const backend = path.resolve('apps/desktop/src-tauri/resources/backend');

export function start(providers = path.join(backend, 'providers')) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bh-'));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(backend, 'main.cjs')],
    { env: { ...process.env, BEEHIVE_DATA_DIR: dir, BEEHIVE_PROVIDERS_DIR: providers }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map(); let n = 0;
  createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)(m); });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++n;
    waiting.set(id, (m) => m.error ? reject(Object.assign(new Error(m.error.message), m.error)) : resolve(m.result));
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
  return { call, dir, stop: () => new Promise((r) => { if (child.exitCode !== null || child.signalCode !== null) return r(); child.on('exit', r); child.stdin.end(); }) };
}

/** Databases to run against; server ones are skipped unless credentials are provided. */
export function targets() {
  const env = process.env;
  return [
    { name: 'SQLite', schema: 'main', full: false, profile: (dir) => ({ provider: 'sqlite', name: 'lite', file: path.join(dir, 't.db') }) },
    { name: 'PostgreSQL', schema: 'public', full: true, skip: env.BEEHIVE_PG_PASSWORD ? false : 'set BEEHIVE_PG_PASSWORD', password: env.BEEHIVE_PG_PASSWORD,
      profile: () => ({ provider: 'postgresql', name: 'pg', host: env.BEEHIVE_PG_HOST ?? '127.0.0.1', port: Number(env.BEEHIVE_PG_PORT ?? 5432),
        database: env.BEEHIVE_PG_DATABASE ?? 'postgres', username: env.BEEHIVE_PG_USER ?? 'postgres' }) },
    ...['MariaDB', 'MySQL'].map((name) => {
      const key = name.toUpperCase();
      return { name, schema: env[`BEEHIVE_${key}_DATABASE`] ?? 'bhtest', full: true, password: env[`BEEHIVE_${key}_PASSWORD`],
        skip: env[`BEEHIVE_${key}_PASSWORD`] ? false : `set BEEHIVE_${key}_PASSWORD`,
        profile: () => ({ provider: name.toLowerCase(), name, host: env[`BEEHIVE_${key}_HOST`] ?? '127.0.0.1', port: Number(env[`BEEHIVE_${key}_PORT`] ?? 3306),
          database: env[`BEEHIVE_${key}_DATABASE`] ?? 'bhtest', username: env[`BEEHIVE_${key}_USER`] ?? 'beehive' }) };
    }),
  ];
}
