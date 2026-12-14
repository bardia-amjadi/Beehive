import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { BeehiveError, type Provider, type Session } from '../../../packages/database-core/src/index';

export type Send = (method: string, ...args: unknown[]) => Promise<any>;

class Host {
  private child?: ChildProcess;
  private pending = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
  private next = 1;
  private closed = false;
  private ready?: Promise<unknown>;
  constructor(private init: (send: Send) => Promise<unknown>) {}

  private start() {
    const child = fork(path.join(__dirname, 'host.cjs'), [], {
      serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: ['--disable-warning=ExperimentalWarning'],
    });
    child.on('message', ({ id, result, error }: any) => {
      const p = this.pending.get(id);
      this.pending.delete(id);
      if (error) p?.reject(new BeehiveError(error.code, error.message)); else p?.resolve(result);
    });
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.fail(new BeehiveError('CONNECTION_LOST', 'The SQLite process stopped unexpectedly'));
    });
    this.child = child;
    return this.init((method, ...args) => this.send(method, args));
  }

  private fail(error: Error) {
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }

  private send(method: string, args: unknown[]): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.next++;
      this.pending.set(id, { resolve, reject });
      this.child!.send({ id, method, args });
    });
  }

  async call(method: string, ...args: unknown[]) {
    if (this.closed) throw new BeehiveError('NOT_CONNECTED', 'Connection is closed');
    if (!this.child) this.ready = this.start();
    await this.ready;
    return this.send(method, args);
  }

  open() { return (this.ready = this.start()); }

  kill(reason: BeehiveError) {
    const child = this.child;
    this.child = undefined;
    child?.kill('SIGKILL');
    this.fail(reason);
  }

  get busy() { return this.pending.size > 0; }
  close() { this.closed = true; this.kill(new BeehiveError('NOT_CONNECTED', 'Connection is closed')); }
}

/** Opens a session over a fresh SQLite process prepared by `init`. */
export async function openSession(init: (send: Send) => Promise<unknown>): Promise<Session & { call: Send }> {
  const host = new Host(init);
  try { await host.open(); } catch (e) { host.close(); throw e; }
  return {
    call: (method, ...args) => host.call(method, ...args),
    listTables: () => host.call('listTables'),
    describeTable: (s, t) => host.call('describeTable', s, t),
    completion: () => host.call('completion'),
    execute: (sql, o) => host.call('execute', sql, o),
    browse: (r) => host.call('browse', r),
    applyChanges: (s, t, c) => host.call('applyChanges', s, t, c),
    applyDdl: (s) => host.call('applyDdl', s),
    async cancel() {
      if (host.busy) host.kill(new BeehiveError('CANCELLED', 'Query cancelled. Any open transaction was rolled back.'));
    },
    async close() { host.close(); },
  };
}

export const provider: Provider = {
  async connect(profile) {
    if (!profile.file) throw new BeehiveError('INVALID_INPUT', 'Choose a database file');
    const { call: _, ...session } = await openSession((send) => send('open', profile.file));
    return session;
  },
};
