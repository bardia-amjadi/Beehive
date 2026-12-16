// Release check: only a newer version is reported, and only our own release pages are linked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { start } from './harness.mjs';

test('update check', async (t) => {
  let body = '', status = 200;
  const server = createServer((_, res) => { res.writeHead(status); res.end(body); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  process.env.BEEHIVE_UPDATE_URL = `http://127.0.0.1:${server.address().port}/version.json`;
  const b = start();
  t.after(async () => { delete process.env.BEEHIVE_UPDATE_URL; server.close(); await b.stop().catch(() => {}); });
  const check = () => b.call('update.check', { current: '0.9.0' });

  body = JSON.stringify({ version: '0.10.0', notes: 'New', date: '2026-12-14', url: 'https://evil.example' });
  assert.deepEqual(await check(), { current: '0.9.0', latest: '0.10.0', newer: true, notes: 'New', date: '2026-12-14', url: 'https://github.com/bardia-amjadi/Beehive/releases/tag/v0.10.0' });
  for (const version of ['0.9.0', '0.8.9']) { body = JSON.stringify({ version }); assert.equal((await check()).newer, false); }
  body = 'junk';
  await assert.rejects(check(), /not valid/);
  status = 404;
  assert.equal((await check()).newer, false);
  await assert.rejects(b.call('update.open', { url: 'https://evil.example' }), /release pages/);
});
