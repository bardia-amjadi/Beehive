import { readFileSync } from 'node:fs';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import type { ConnectionProfile } from '../../contracts/src/index';

/** TLS settings shared by the server providers. `undefined` means an unencrypted connection. */
export function tlsOptions(p: ConnectionProfile) {
  if (!p.ssl || p.ssl === 'disable') return undefined;
  const file = (path?: string) => (path ? readFileSync(path) : undefined);
  const full = p.ssl === 'verify-full';
  return {
    ca: file(p.sslCa), cert: file(p.sslCert), key: file(p.sslKey),
    rejectUnauthorized: full || p.ssl === 'verify-ca',
    // The name checked is the database server's, even when the traffic goes through a tunnel.
    checkServerIdentity: (_: string, cert: PeerCertificate) => (full ? checkServerIdentity(p.host ?? 'localhost', cert) : undefined),
  };
}
