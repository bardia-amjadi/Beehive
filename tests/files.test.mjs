// JSON and Excel files as data sources that can be queried and edited.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { start } from './harness.mjs';

async function connect(b, provider, file) {
  const { id } = await b.call('connections.save', { profile: { provider, name: provider, file } });
  await b.call('connections.open', { id });
  return id;
}

test('JSON source', async (t) => {
  const b = start();
  t.after(() => b.stop().catch(() => {}));
  const file = path.join(b.dir, 'data.json');
  const text = '{"people":[{"id":9007199254740993,"name":"a \\" 12345678901234567890","zip":"007","tags":["x"]},{"id":2,"name":null,"zip":"010","extra":true}],"cities":[{"Name":"Oslo","name":"dup"}],"note":"not a table"}';
  writeFileSync(file, text);
  const id = await connect(b, 'json', file);
  assert.deepEqual((await b.call('schema.tables', { id })).map((x) => x.name), ['cities', 'people']);
  const run = async (sql) => (await b.call('query.execute', { id, sql })).results[0].rows;
  // Long integers and leading zeros survive exactly.
  assert.deepEqual(await run('SELECT id, name, zip, tags, extra FROM people ORDER BY id'), [
    ['2', null, '010', null, 'true'], ['9007199254740993', 'a " 12345678901234567890', '007', '["x"]', null],
  ]);
  assert.equal(readFileSync(file, 'utf8'), text); // reading never writes

  const browse = () => b.call('data.browse', { id, request: { schema: 'main', table: 'people', offset: 0, limit: 10 } });
  const apply = (changes) => b.call('data.apply', { id, schema: 'main', table: 'people', changes });
  const saved = () => readFileSync(file, 'utf8');
  let page = await browse();
  assert.equal(page.editable, true);
  await apply([{ kind: 'update', key: { [page.rowKey]: page.rowKeys[1] }, values: { name: 'Bo', extra: 'false' } }]);
  // Types, long numbers, other tables and unrelated keys all survive the rewrite.
  assert.equal(saved(), '{"people":[{"id":9007199254740993,"name":"a \\" 12345678901234567890","zip":"007","tags":["x"]},{"id":2,"name":"Bo","zip":"010","extra":false}],"cities":[{"Name":"Oslo","name":"dup"}],"note":"not a table"}');
  assert.ok(readdirSync(b.dir).some((f) => f.startsWith('data.before-edit-')));
  // A page loaded before the last save cannot address rows.
  await assert.rejects(apply([{ kind: 'delete', key: { rowid: '1' } }]), /changed since/);

  await run("INSERT INTO people (id, name, zip) VALUES (3, 'Cy', '020')");
  await run("DELETE FROM people WHERE name = 'Bo'");
  assert.deepEqual(JSON.parse(saved()).people.map((p) => p.zip), ['007', '020']);
  assert.match(saved(), /"id":9007199254740993/);
  assert.equal(JSON.parse(saved()).people[1].id, 3);

  // Manual transactions reach the file only on commit.
  const manual = (sql) => b.call('query.execute', { id, sql, autoCommit: false });
  const beforeTx = saved();
  assert.equal((await manual("UPDATE people SET name = 'Z'")).inTransaction, true);
  assert.equal(saved(), beforeTx);
  await manual('ROLLBACK');
  assert.deepEqual(await run('SELECT name FROM people WHERE id = 3'), [['Cy']]);
  await manual("UPDATE people SET name = 'Z' WHERE id = 3");
  await manual('COMMIT');
  assert.equal(JSON.parse(saved()).people[1].name, 'Z');

  await assert.rejects(run('DROP TABLE people'), /not available/);
  await assert.rejects(run('DELETE FROM people'), /last row/);
  assert.equal(JSON.parse(saved()).people.length, 2);

  // Outside changes are picked up, never overwritten.
  writeFileSync(file, '{"people":[{"id":7,"name":"new"}]}');
  assert.deepEqual(await run('SELECT id FROM people'), [['7']]);

  const bad = path.join(b.dir, 'bad.json');
  writeFileSync(bad, '[1,2]');
  await assert.rejects(connect(b, 'json', bad), /array of objects/);
});

test('Excel source', async (t) => {
  const b = start();
  t.after(() => b.stop().catch(() => {}));
  const file = path.join(b.dir, 'book.xlsx');
  await b.call('transfer.exportRows', { path: file, format: 'xlsx', columns: ['code', 'label'], rows: [['007', 'x'], ['10', null]] });
  const id = await connect(b, 'excel', file);
  assert.deepEqual((await b.call('schema.tables', { id })).map((x) => x.name), ['Data']);
  const run = async (sql) => (await b.call('query.execute', { id, sql })).results[0].rows;
  assert.deepEqual(await run('SELECT code, label FROM Data ORDER BY rowid'), [['007', 'x'], ['10', null]]);

  await run("UPDATE Data SET label = 'changed <&>' WHERE code = '007'");
  await run("INSERT INTO Data VALUES ('008', 'added')");
  await run("DELETE FROM Data WHERE code = '10'");
  assert.deepEqual(await run('SELECT code, label FROM Data ORDER BY rowid').then((r) => r), [['007', 'changed <&>'], ['008', 'added']]);

  const junk = path.join(b.dir, 'junk.xlsx');
  writeFileSync(junk, 'nope');
  await assert.rejects(connect(b, 'excel', junk), /Not a readable/);
});
