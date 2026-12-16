// CockroachDB, Redshift and TiDB reuse the PostgreSQL and MySQL drivers. Without those servers here, these
// tests only prove the wiring against a PostgreSQL / MariaDB server. They say nothing about the real products.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, targets } from './harness.mjs';

const real = Object.fromEntries(targets().map((t) => [t.name, t]));
for (const [provider, via] of [['cockroachdb', 'PostgreSQL'], ['redshift', 'PostgreSQL'], ['tidb', 'MariaDB']]) {
  const db = real[via];
  test(`${provider}: connects through the ${via} driver, lists tables, read-only and backup state`, { skip: db.skip }, async (t) => {
    const b = start();
    t.after(() => b.stop().catch(() => {}));
    const listed = (await b.call('providers.list')).find((p) => p.id === provider);
    assert.ok(listed.installed, listed.problem);
    const { id } = await b.call('connections.save', { profile: { ...db.profile(b.dir), provider, readOnly: true } });
    await b.call('connections.open', { id, password: db.password });
    const run = (sql) => b.call('query.execute', { id, sql });
    await assert.rejects(run('CREATE TABLE alias_t (id integer)'), /read-only/);
    await b.call('connections.lock', { id, locked: false });
    await run('DROP TABLE IF EXISTS alias_t');
    await run('CREATE TABLE alias_t (id integer PRIMARY KEY)');
    await run('INSERT INTO alias_t VALUES (1)');
    assert.ok((await b.call('schema.tables', { id })).some((x) => x.name === 'alias_t'));
    const info = await b.call('backup.info', { id });
    assert.equal(info.available, false);
    await assert.rejects(b.call('query.plan', { id, sql: 'SELECT 1' }), /not available for this database/);
    await run('DROP TABLE alias_t');
  });
}
