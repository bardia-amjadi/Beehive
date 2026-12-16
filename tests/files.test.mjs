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

test('CSV source', async (t) => {
  const b = start();
  t.after(() => b.stop().catch(() => {}));
  const file = path.join(b.dir, 'people.csv');
  const text = '\uFEFFid;name;note\r\n1;"Ann; ""A""";007\r\n2;Bo;"two\r\nlines"\r\n3;Cy;\r\n';
  writeFileSync(file, text);
  const id = await connect(b, 'csv', file);
  assert.deepEqual((await b.call('schema.tables', { id })).map((x) => x.name), ['people']);
  const run = async (sql) => (await b.call('query.execute', { id, sql })).results[0].rows;
  assert.deepEqual(await run('SELECT id, name, note FROM people ORDER BY id'), [['1', 'Ann; "A"', '007'], ['2', 'Bo', 'two\r\nlines'], ['3', 'Cy', '']]);
  assert.equal(readFileSync(file, 'utf8'), text);

  await run("UPDATE people SET name = 'B, o' WHERE id = '2'");
  // Untouched rows keep their exact text; the delimiter, line ending and byte order mark stay.
  assert.equal(readFileSync(file, 'utf8'), '\uFEFFid;name;note\r\n1;"Ann; ""A""";007\r\n2;"B, o";"two\r\nlines"\r\n3;Cy;\r\n'.replace('"B, o"', 'B, o'));
  await run("INSERT INTO people (id, name, note) VALUES ('4', 'Di;x', 'n')");
  await run("DELETE FROM people WHERE id = '1'");
  assert.equal(readFileSync(file, 'utf8'), '\uFEFFid;name;note\r\n2;B, o;"two\r\nlines"\r\n3;Cy;\r\n4;"Di;x";n\r\n');
  assert.ok(readdirSync(b.dir).some((f) => f.startsWith('people.before-edit-')));

  const tsv = path.join(b.dir, 'p.tsv');
  writeFileSync(tsv, 'a\tb\n1\t2\n');
  const tid = await connect(b, 'csv', tsv);
  assert.deepEqual((await b.call('query.execute', { id: tid, sql: 'SELECT b FROM p' })).results[0].rows, [['2']]);
  writeFileSync(path.join(b.dir, 'bad.csv'), 'a,b\n1,2,3\n');
  const bad = await b.call('connections.save', { profile: { provider: 'csv', name: 'bad', file: path.join(b.dir, 'bad.csv') } });
  await assert.rejects(b.call('connections.open', { id: bad.id }), /more values/);
});

test('Parquet source', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const b = start();
  t.after(() => b.stop().catch(() => {}));
  const file = path.join(b.dir, 'events.parquet');
  const py = (code) => execFileSync('python3', ['-I', '-c', code, file], { encoding: 'utf8' });
  py(`import sys, pyarrow as pa, pyarrow.parquet as pq
pq.write_table(pa.table({'id': pa.array([1, 2, 9007199254740993], pa.int64()), 'name': ['a', None, 'c'], 'score': [1.5, 2.5, None], 'ok': [True, False, True]}), sys.argv[1])`);
  const id = await connect(b, 'parquet', file);
  const run = async (sql) => (await b.call('query.execute', { id, sql })).results[0].rows;
  assert.deepEqual(await run('SELECT id, name, score, ok FROM events ORDER BY id'), [['1', 'a', '1.5', 'true'], ['2', null, '2.5', 'false'], ['9007199254740993', 'c', null, 'true']]);
  await run("UPDATE events SET name = 'b', score = 7 WHERE id = '2'");
  await run("INSERT INTO events (id, name, score, ok) VALUES ('4', 'd', '0.25', 'false')");
  await run("DELETE FROM events WHERE id = '1'");
  // An independent reader sees exactly the edited data, with the original types.
  assert.equal(py(`import sys, pyarrow.parquet as pq
t = pq.read_table(sys.argv[1]); print(t.schema.types); print(t.to_pylist())`).trim(),
  "[DataType(int64), DataType(string), DataType(double), DataType(bool)]\n[{'id': 2, 'name': 'b', 'score': 7.0, 'ok': False}, {'id': 9007199254740993, 'name': 'c', 'score': None, 'ok': True}, {'id': 4, 'name': 'd', 'score': 0.25, 'ok': False}]");
  assert.ok(readdirSync(b.dir).some((f) => f.startsWith('events.before-edit-')));
  await assert.rejects(run("UPDATE events SET id = 'x' WHERE id = '2'"), /whole number/);

  // Types that cannot be written back exactly make the file read-only, and nothing changes.
  const other = path.join(b.dir, 'dates.parquet');
  execFileSync('python3', ['-I', '-c', `import sys, datetime, pyarrow as pa, pyarrow.parquet as pq
pq.write_table(pa.table({'d': [datetime.datetime(2026, 1, 2, 3, 4, 5)]}), sys.argv[1])`, other]);
  const did = await connect(b, 'parquet', other);
  assert.equal((await b.call('query.execute', { id: did, sql: 'SELECT d FROM dates' })).results[0].rows.length, 1);
  await assert.rejects(b.call('query.execute', { id: did, sql: "UPDATE dates SET d = 'x'" }), /read-only here/);
});
