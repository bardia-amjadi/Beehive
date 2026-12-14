// Drives the built sidecar over stdio, against real databases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, cpSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import { start, targets } from './harness.mjs';
import path from 'node:path';

const backend = path.resolve('apps/desktop/src-tauri/resources/backend');

async function suite(t, b, profile, password, { schema, setup, slow }) {
  const saved = await b.call('connections.save', { profile: { ...profile, password: 'must-not-persist' } });
  const id = saved.id;
  assert.equal(saved.password, undefined);
  await b.call('connections.open', { id, password });
  const run = (sql, extra) => b.call('query.execute', { id, sql, ...extra });
  await run(setup);

  await t.test('schema discovery', async () => {
    const tables = await b.call('schema.tables', { id });
    assert.ok(tables.some((x) => x.name === 'bh_city' && x.schema === schema));
    const d = await b.call('schema.table', { id, schema, table: 'bh_person' });
    assert.equal(d.columns.find((c) => c.name === 'id').primaryKey, 1);
    assert.deepEqual(d.foreignKeys[0].columns, ['city_id']);
    assert.ok(d.indexes.some((i) => i.name === 'bh_person_name' && i.columns[0] === 'name'));
    assert.ok((await b.call('schema.completion', { id })).some((x) => x.columns.includes('city_id')));
  });

  await t.test('multiple statements, precision, NULL and row limit', async () => {
    const r = await run(`SELECT 9007199254740993 AS big, NULL AS n; -- note\n SELECT name FROM bh_person ORDER BY id; `, { maxRows: 2 });
    assert.deepEqual(r.results[0].rows, [['9007199254740993', null]]);
    assert.equal(r.results[1].rows.length, 2);
    assert.equal(r.results[1].truncated, true);
  });

  await t.test('browse: pagination, sort, filter', async () => {
    const req = { schema, table: 'bh_person', offset: 0, limit: 2, sort: { column: 'name', descending: true } };
    const page = await b.call('data.browse', { id, request: req });
    assert.deepEqual(page.rows.map((r) => r[1]), ['Cyrus', 'Bo_b']);
    assert.equal(page.hasMore, true);
    const f = await b.call('data.browse', { id, request: { ...req, filter: { column: 'name', op: 'contains', value: '_' } } });
    assert.deepEqual(f.rows.map((r) => r[1]), ['Bo_b']);
    await assert.rejects(b.call('data.browse', { id, request: { ...req, sort: { column: 'x"; DROP TABLE bh_person;--' } } }), /Unknown column/);
  });

  await t.test('edits are atomic', async () => {
    const apply = (changes) => b.call('data.apply', { id, schema, table: 'bh_person', changes });
    await apply([
      { kind: 'insert', values: { id: '10', name: 'Dana', city_id: null } },
      { kind: 'update', key: { id: '10' }, values: { name: "D'ana" } },
    ]);
    assert.deepEqual((await run('SELECT name FROM bh_person WHERE id = 10')).results[0].rows, [["D'ana"]]);
    await assert.rejects(apply([
      { kind: 'delete', key: { id: '10' } },
      { kind: 'delete', key: { id: '999' } },
    ]), { code: 'CONFLICT' });
    assert.equal((await run('SELECT count(*) FROM bh_person WHERE id = 10')).results[0].rows[0][0], '1');
  });

  await t.test('manual transactions roll back', async () => {
    const r = await run('DELETE FROM bh_person', { autoCommit: false });
    assert.equal(r.inTransaction, true);
    assert.equal((await run('ROLLBACK')).inTransaction, false);
    assert.equal((await run('SELECT count(*) FROM bh_person')).results[0].rows[0][0], '4');
  });

  await t.test('cancel a running query, then keep working', async () => {
    const cancelled = assert.rejects(run(slow), /cancel/i); // attach before cancelling
    await new Promise((r) => setTimeout(r, 700));
    await b.call('query.cancel', { id });
    await cancelled;
    assert.equal((await run('SELECT 1')).results[0].rows[0][0], '1');
  });

  await t.test('history records status and redacts passwords', async () => {
    await assert.rejects(run("CREATE USER x PASSWORD 's3cret' nonsense"));
    const [last] = await b.call('history.list', { search: 'CREATE USER' });
    assert.equal(last.status, 'error');
    assert.ok(!last.sql.includes('s3cret'));
    assert.ok(!readFileSync(path.join(b.dir, 'beehive.db')).includes('must-not-persist'));
  });
  await run('DROP TABLE bh_person; DROP TABLE bh_city');
}

const setup = `DROP TABLE IF EXISTS bh_person; DROP TABLE IF EXISTS bh_city;
  CREATE TABLE bh_city (id INTEGER PRIMARY KEY, name TEXT);
  CREATE TABLE bh_person (id INTEGER PRIMARY KEY, name VARCHAR(100) NOT NULL, city_id INTEGER REFERENCES bh_city(id));
  CREATE INDEX bh_person_name ON bh_person(name);
  INSERT INTO bh_city VALUES (1, 'Tehran');
  INSERT INTO bh_person VALUES (1, 'Ana', 1), (2, 'Bo_b', 1), (3, 'Cyrus', NULL);`;

test('SQLite', async (t) => {
  const b = start();
  t.after(() => b.stop().catch(() => {}));
  const file = path.join(b.dir, 'sample.db');
  new DatabaseSync(file).close();
  writeFileSync(file, '');
  await suite(t, b, { provider: 'sqlite', name: 'lite', file }, undefined, {
    schema: 'main', setup,
    slow: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT count(*) FROM c',
  });
  await assert.rejects(b.call('connections.test', { profile: { provider: 'sqlite', name: 'x', file: file + '.nope' } }), /No database file/);
  await b.stop();
});

for (const target of targets().slice(1)) {
  test(target.name, { skip: target.skip }, async (t) => {
    const b = start();
    t.after(() => b.stop().catch(() => {}));
    const profile = target.profile(b.dir);
    const slow = profile.provider === 'postgresql' ? 'SELECT pg_sleep(30)'
      : 'SELECT COUNT(*) FROM information_schema.columns a, information_schema.columns b, information_schema.columns c';
    await suite(t, b, profile, target.password, { schema: target.schema, setup, slow });
    await assert.rejects(b.call('connections.test', { profile, password: 'wrong-password' }), /authentication failed|Access denied/);
    await b.stop();
  });
}

test('tampered provider is refused', async (t) => {
  const copy = mkdtempSync(path.join(os.tmpdir(), 'bh-prov-'));
  cpSync(path.join(backend, 'providers'), copy, { recursive: true });
  appendFileSync(path.join(copy, 'sqlite', 'index.cjs'), '\n// changed');
  const b = start(copy);
  t.after(() => b.stop().catch(() => {}));
  const sqlite = (await b.call('providers.list')).find((p) => p.id === 'sqlite');
  assert.equal(sqlite.installed, false);
  assert.match(sqlite.problem, /Integrity/);
  await b.stop();
});
