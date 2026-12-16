// Read-only connections and query plans, against every configured database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { start, targets } from './harness.mjs';

const { outputFiles } = buildSync({ entryPoints: ['packages/database-core/src/safety.ts'], bundle: true, format: 'esm', write: false });
const { isReadOnlySql } = await import(`data:text/javascript,${encodeURIComponent(outputFiles[0].text)}`);

test('read-only statement check', () => {
  for (const sql of ['SELECT 1', "select 'delete from x' as \"update\"", 'WITH a AS (SELECT 1) SELECT * FROM a; -- drop table t', 'SHOW TABLES', 'EXPLAIN SELECT 1', 'BEGIN; SELECT 1; COMMIT', '(select 1)']) {
    assert.ok(isReadOnlySql(sql), sql);
  }
  for (const sql of ['DELETE FROM t', 'SELECT 1; DROP TABLE t', 'SELECT * INTO copy FROM t', 'WITH a AS (DELETE FROM t RETURNING *) SELECT * FROM a',
    'SET default_transaction_read_only = off', "SELECT set_config('default_transaction_read_only','off',false)", 'PRAGMA query_only = OFF',
    'SELECT 1 /*! ; DROP TABLE t */', 'EXEC sp_drop', 'BEGIN READ WRITE', 'EXPLAIN ANALYZE UPDATE t SET a = 1', 'select 1 delete from t']) {
    assert.ok(!isReadOnlySql(sql), sql);
  }
});

for (const db of targets()) {
  test(`${db.name}: read-only connection and plan`, { skip: db.skip }, async (t) => {
    const b = start();
    t.after(() => b.stop().catch(() => {}));
    const profile = { ...db.profile(b.dir), environment: 'production', readOnly: true };
    if (profile.file) new DatabaseSync(profile.file).exec('VACUUM');
    const { id } = await b.call('connections.save', { profile });
    await b.call('connections.open', { id, password: db.password });
    const run = (sql) => b.call('query.execute', { id, sql });
    const create = 'CREATE TABLE safety_t (id integer PRIMARY KEY, name varchar(20))';
    await assert.rejects(run(create), /read-only/);
    await assert.rejects(b.call('data.apply', { id, schema: db.schema, table: 'safety_t', changes: [] }), /read-only/);
    await b.call('connections.lock', { id, locked: false });
    await run('DROP TABLE IF EXISTS safety_t');
    await run(create);
    try {
      const plan = await b.call('query.plan', { id, sql: "SELECT * FROM safety_t WHERE name = 'x';" });
      assert.match(JSON.stringify(plan), /safety_t/);
      assert.match(JSON.stringify(plan), /Reads the whole table/);
      await assert.rejects(b.call('query.plan', { id, sql: 'SELECT 1; SELECT 2' }), /one statement/);
      await b.call('connections.lock', { id, locked: true });
      assert.equal((await run('SELECT count(*) FROM safety_t')).results[0].rows[0][0], '0');
    } finally {
      await b.call('connections.lock', { id, locked: false });
      await run('DROP TABLE safety_t');
    }
  });
}
