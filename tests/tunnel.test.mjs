// SSH tunnels (against an in-process SSH server) and TLS modes (against the local PostgreSQL).
import test from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import ssh2 from 'ssh2';
import { start, targets } from './harness.mjs';

async function sshServer() {
  const { private: hostKey } = ssh2.utils.generateKeyPairSync('ed25519');
  const clients = new Set();
  let forwarded = 0;
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    clients.add(client);
    client.on('error', () => {});
    client.on('authentication', (a) => (a.method === 'password' && a.username === 'tunnel' && a.password === 'ssh-pass' ? a.accept() : a.reject(['password'])));
    client.on('session', () => {});
    client.on('tcpip', (accept, reject, info) => {
      const target = connect(info.destPort, info.destIP, () => { forwarded++; const s = accept(); s.pipe(target).pipe(s); });
      target.on('error', () => reject());
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { port: server.address().port, forwarded: () => forwarded, close: () => { clients.forEach((c) => c.end()); server.close(); } };
}

for (const db of targets().filter((d) => d.full)) {
  test(`${db.name}: through SSH`, { skip: db.skip }, async (t) => {
    const ssh = await sshServer();
    const b = start();
    t.after(async () => { await b.stop().catch(() => {}); ssh.close(); });
    const profile = { ...db.profile(b.dir), sshHost: '127.0.0.1', sshPort: ssh.port, sshUser: 'tunnel', sshAuth: 'password' };
    const attempt = (p, sshSecret = 'ssh-pass') => b.call('connections.test', { profile: p, password: db.password, sshSecret });

    // An unknown server is refused and its fingerprint reported; a different one is refused too.
    const unknown = await attempt(profile).then(() => assert.fail('trusted an unknown host'), (e) => e);
    assert.equal(unknown.code, 'SSH_HOST_UNKNOWN');
    const fingerprint = /SHA256:\S+/.exec(unknown.message)[0];
    await assert.rejects(attempt({ ...profile, sshFingerprint: 'SHA256:somethingelse' }), { code: 'SSH_HOST_CHANGED' });
    await assert.rejects(attempt({ ...profile, sshFingerprint: fingerprint }, 'wrong'), { code: 'SSH_FAILED' });
    assert.equal(ssh.forwarded(), 0);

    const { id } = await b.call('connections.save', { profile: { ...profile, sshFingerprint: fingerprint } });
    await b.call('connections.open', { id, password: db.password, sshSecret: 'ssh-pass' });
    const out = await b.call('query.execute', { id, sql: 'SELECT 41 + 1' });
    assert.equal(out.results[0].rows[0][0], '42');
    assert.ok(ssh.forwarded() > 0);
    await b.call('connections.close', { id });
  });
}

const pg = targets().find((d) => d.name === 'PostgreSQL');
test('TLS modes', { skip: pg.skip || (process.env.BEEHIVE_PG_CA ? false : 'set BEEHIVE_PG_CA to the server certificate') }, async (t) => {
  // Some machines add their own certificate options; the app never passes NODE_OPTIONS on.
  delete process.env.NODE_OPTIONS;
  const b = start();
  t.after(() => b.stop().catch(() => {}));
  const attempt = (extra) => b.call('connections.test', { profile: { ...pg.profile(b.dir), ...extra }, password: pg.password });
  const sslCa = process.env.BEEHIVE_PG_CA;
  await attempt({ ssl: 'require' });
  await assert.rejects(attempt({ ssl: 'verify-ca' }), /self.signed|certificate/i);
  await attempt({ ssl: 'verify-ca', sslCa });
  // The certificate names the machine, not this address.
  await assert.rejects(attempt({ ssl: 'verify-full', sslCa }), /altnames|does not match/i);
});
