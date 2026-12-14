// Export every format and import it back against real databases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, openSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { start, targets } from './harness.mjs';

const rows = [
  ['1', 'plain', '10.50'],
  ['2', 'comma, "quote" and \'apostrophe\' \\ backslash', null],
  ['3', 'two\nlines <tag> & ünï', '-3.00'],
  ['4', '', '0.00'],
  ['5', null, '7.25'],
];

for (const target of targets()) {
  test(`${target.name} import and export`, { skip: target.skip }, async (t) => {
    const b = start();
    t.after(() => b.stop().catch(() => {}));
    const profile = target.profile(b.dir);
    if (profile.file) closeSync(openSync(profile.file, 'w'));
    const { id } = await b.call('connections.save', { profile });
    await b.call('connections.open', { id, password: target.password });
    const schema = target.schema;
    const run = (sql) => b.call('query.execute', { id, sql });
    const read = async (table) => (await run(`SELECT id, note, price FROM ${table} ORDER BY id`)).results[0].rows;
    const price = target.name === 'SQLite' ? 'TEXT' : 'DECIMAL(10,2)';
    await run(`DROP TABLE IF EXISTS bh_src; DROP TABLE IF EXISTS bh_dst;
      CREATE TABLE bh_src (id INTEGER PRIMARY KEY, note TEXT, price ${price});
      CREATE TABLE bh_dst (id INTEGER PRIMARY KEY, note TEXT, price ${price})`);
    await b.call('data.apply', { id, schema, table: 'bh_src', changes: rows.map(([i, note, p]) => ({ kind: 'insert', values: { id: i, note, price: p } })) });

    const load = (file, extra = {}) => b.call('transfer.import', { id, request: {
      jobId: 'i', path: file, options: {}, schema, table: 'bh_dst', mapping: { id: 0, note: 1, price: 2 }, emptyAsNull: false, ...extra,
    } });
    for (const format of ['csv', 'json', 'xlsx', 'sql', 'xml']) {
      const file = path.join(b.dir, `out.${format}`);
      const done = await b.call('transfer.export', { id, request: { jobId: 'e', path: file, format, schema, table: 'bh_src' } });
      assert.equal(done.rows, 5, format);
      assert.equal(existsSync(`${file}.partial`), false);
      await run('DELETE FROM bh_dst');
      if (format === 'sql') await run(readFileSync(file, 'utf8').replaceAll('bh_src', 'bh_dst'));
      else if (format === 'xml') { assert.match(readFileSync(file, 'utf8'), /&lt;tag&gt; &amp; ünï/); continue; }
      else assert.equal((await load(file)).rows, 5, format);
      assert.deepEqual(await read('bh_dst'), await read('bh_src'), format);
    }

    // One bad row rolls everything back and is named.
    const broken = path.join(b.dir, 'broken.csv');
    writeFileSync(broken, 'id,note,price\r\n10,a,1\r\n11,b,2\r\n10,duplicate,3\r\n');
    await run('DELETE FROM bh_dst');
    await assert.rejects(load(broken), /Row 3/);
    assert.equal((await read('bh_dst')).length, 0);
    const preview = await b.call('transfer.preview', { path: broken, options: {} });
    assert.deepEqual(preview.columns, ['id', 'note', 'price']);
    assert.equal(preview.rows.length, 3);

    // Larger than one page and one batch.
    const big = path.join(b.dir, 'big.csv');
    writeFileSync(big, 'id,note,price\n' + Array.from({ length: 2500 }, (_, i) => `${i + 1},n${i},1`).join('\n'));
    assert.equal((await load(big)).rows, 2500);
    const out = path.join(b.dir, 'big.json');
    await b.call('transfer.export', { id, request: { jobId: 'e', path: out, format: 'json', schema, table: 'bh_dst' } });
    assert.equal(new Set(JSON.parse(readFileSync(out, 'utf8')).map((r) => r.id)).size, 2500);

    await assert.rejects(b.call('transfer.export', { id, request: { jobId: 'e', path: path.join(b.dir, 'x.exe'), format: 'csv', schema, table: 'bh_dst' } }), /must end with/);
    await run('DROP TABLE bh_src; DROP TABLE bh_dst');
  });
}
