// Back up, damage the data, restore, compare.
import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, existsSync, openSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { start, targets } from './harness.mjs';

for (const target of targets()) {
  test(`${target.name} backup and restore`, { skip: target.skip }, async (t) => {
    const b = start();
    t.after(() => b.stop().catch(() => {}));
    const profile = target.profile(b.dir);
    if (profile.file) closeSync(openSync(profile.file, 'w'));
    const { id } = await b.call('connections.save', { profile });
    await b.call('connections.open', { id, password: target.password });
    const run = (sql) => b.call('query.execute', { id, sql });
    const read = async () => (await run('SELECT id, note FROM bh_backup ORDER BY id')).results[0].rows;
    await run("DROP TABLE IF EXISTS bh_backup; CREATE TABLE bh_backup (id INTEGER PRIMARY KEY, note VARCHAR(100)); INSERT INTO bh_backup VALUES (1, 'quote '' and ünï'), (2, NULL)");

    const info = await b.call('backup.info', { id });
    assert.equal(info.available, true, info.reason);
    const file = path.join(b.dir, `copy.${info.extension}`);
    assert.ok((await b.call('backup.run', { id, path: file, jobId: 'b' })).bytes > 0);
    assert.equal(existsSync(`${file}.partial`), false);

    const before = await read();
    await run("DELETE FROM bh_backup; INSERT INTO bh_backup VALUES (9, 'later')");
    const result = await b.call('backup.restore', { id, path: file, jobId: 'r' });
    assert.deepEqual(await read(), before);
    if (profile.file) assert.ok(existsSync(result.previous), 'the replaced file is kept');

    // A bad file is refused and nothing changes.
    const junk = path.join(b.dir, `junk.${info.extension}`);
    writeFileSync(junk, profile.provider === 'sqlite' || profile.provider === 'postgresql' ? 'not a backup' : '\\! touch ' + path.join(b.dir, 'ran') + '\nnot sql;\n');
    await assert.rejects(b.call('backup.restore', { id, path: junk, jobId: 'r' }));
    assert.equal(existsSync(path.join(b.dir, 'ran')), false, 'client commands must not run');
    assert.deepEqual(await read(), before);
    await assert.rejects(b.call('backup.run', { id, path: path.join(b.dir, 'x.exe'), jobId: 'b' }), /must end with/);
    await run('DROP TABLE bh_backup');
  });
}
