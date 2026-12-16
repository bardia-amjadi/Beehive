/** SSH port forwarding. The server's host key must match the one the user accepted. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { Client } from 'ssh2';
import type { ConnectionProfile } from '../../../../packages/contracts/src/index';
import { BeehiveError } from '../../../../packages/database-core/src/index';

export interface Tunnel { host: string; port: number; close(): void; }

export async function openTunnel(p: ConnectionProfile, secret: string | undefined): Promise<Tunnel> {
  const ssh = new Client();
  const sockets = new Set<Socket>();
  let seen = '';
  let privateKey: Buffer | undefined;
  if (p.sshAuth === 'key') {
    if (!p.sshKeyFile) throw new BeehiveError('INVALID_INPUT', 'Choose the SSH private key file');
    try { privateKey = readFileSync(p.sshKeyFile); }
    catch { throw new BeehiveError('INVALID_INPUT', `Cannot read the SSH key file ${p.sshKeyFile}`); }
  }
  await new Promise<void>((resolve, reject) => {
    ssh.once('ready', () => resolve());
    ssh.on('error', (e) => {
      if (seen && seen !== p.sshFingerprint) {
        reject(p.sshFingerprint
          ? new BeehiveError('SSH_HOST_CHANGED', `The SSH server's identity changed. Expected ${p.sshFingerprint}, got ${seen}. Someone may be intercepting the connection. Only accept it if the server was reinstalled: clear the saved fingerprint in the connection settings.`)
          : new BeehiveError('SSH_HOST_UNKNOWN', `First connection to this SSH server. Its fingerprint is ${seen}`));
      } else reject(new BeehiveError('SSH_FAILED', `SSH: ${e.message}`));
    });
    try {
      ssh.connect({
        host: p.sshHost, port: p.sshPort ?? 22, username: p.sshUser,
        ...(privateKey ? { privateKey, passphrase: secret } : { password: secret ?? '' }),
        readyTimeout: (p.timeoutSeconds ?? 15) * 1000, keepaliveInterval: 15000,
        hostVerifier: (key: Buffer) => {
          seen = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
          return seen === p.sshFingerprint;
        },
      });
    } catch (e: any) { reject(new BeehiveError('SSH_FAILED', `SSH: ${e.message}`)); }
  }).catch((e) => { ssh.end(); throw e; });

  // Listens on this computer only, on a port chosen by the system.
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    ssh.forwardOut('127.0.0.1', socket.remotePort ?? 0, p.host ?? '127.0.0.1', p.port!, (error, stream) => {
      if (error) return void socket.destroy();
      stream.on('error', () => socket.destroy());
      socket.pipe(stream).pipe(socket);
    });
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const close = () => { server.close(); sockets.forEach((s) => s.destroy()); ssh.end(); };
  ssh.on('close', close);
  return { host: '127.0.0.1', port: (server.address() as { port: number }).port, close };
}
