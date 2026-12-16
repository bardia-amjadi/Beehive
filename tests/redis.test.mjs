// Redis keys as a table, and the command editor. Needs BEEHIVE_REDIS_PASSWORD (and optionally _PORT) for a throwaway server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './harness.mjs';

const password = process.env.BEEHIVE_REDIS_PASSWORD;
test('Redis', { skip: password ? false : 'set BEEHIVE_REDIS_PASSWORD' }, async (t) => {
  const b = start();
  t.after(() => b.stop().catch(() => {}));
  const profile = { provider: 'redis', name: 'r', host: '127.0.0.1', port: Number(process.env.BEEHIVE_REDIS_PORT ?? 6379), database: '5' };
  await assert.rejects(b.call('connections.test', { profile, password: 'wrong' }), /./);
  const { id } = await b.call('connections.save', { profile });
  await b.call('connections.open', { id, password });
  const cmd = async (sql) => (await b.call('query.execute', { id, sql })).results.map((r) => r.rows.map((x) => x[0]));
  await cmd('FLUSHDB');
  assert.deepEqual(await cmd('SET greeting "hello world"\nHSET user:1 name Ann age 30\nRPUSH queue a b c\nSADD tags x y\nZADD board 1.5 ann 2 bo\nSET temp 1 EX 100'),
    [['OK'], ['2'], ['3'], ['2'], ['2'], ['OK']]);
  await assert.rejects(cmd('SELECT 1'), /not available/);
  await assert.rejects(cmd('NOSUCH'), /unknown command/i);

  const browse = (extra = {}) => b.call('data.browse', { id, request: { schema: 'db5', table: 'keys', offset: 0, limit: 100, ...extra } });
  let page = await browse();
  assert.equal(page.editable, true);
  const row = (k) => page.rows.find((r) => r[0] === k);
  assert.deepEqual(page.rows.map((r) => r[0]), ['board', 'greeting', 'queue', 'tags', 'temp', 'user:1']);
  assert.deepEqual(row('greeting'), ['greeting', 'string', null, 'hello world']);
  assert.deepEqual(JSON.parse(row('user:1')[3]), { name: 'Ann', age: '30' });
  assert.deepEqual(JSON.parse(row('board')[3]), { ann: 1.5, bo: 2 });
  assert.deepEqual(JSON.parse(row('queue')[3]), ['a', 'b', 'c']);
  assert.ok(Number(row('temp')[2]) > 90);
  assert.deepEqual((await browse({ filter: { column: 'key', op: 'contains', value: 'user' } })).rows.map((r) => r[0]), ['user:1']);
  assert.deepEqual((await browse({ filter: { column: 'type', op: '=', value: 'hash' } })).rows.map((r) => r[0]), ['user:1']);
  assert.deepEqual((await browse({ sort: { column: 'key', descending: true }, limit: 2 })).rows.map((r) => r[0]), ['user:1', 'temp']);
  assert.equal((await browse({ limit: 2 })).hasMore, true);

  const apply = (changes) => b.call('data.apply', { id, schema: 'db5', table: 'keys', changes });
  await apply([
    { kind: 'update', key: { key: 'greeting' }, values: { value: 'bye' } },
    { kind: 'update', key: { key: 'user:1' }, values: { value: '{"name":"Bea","age":31}' } },
    { kind: 'update', key: { key: 'temp' }, values: { ttl: null } },
    { kind: 'update', key: { key: 'queue' }, values: { ttl: '60', value: '["z"]' } },
    { kind: 'insert', values: { key: 'new', type: 'zset', value: '{"m": 3}' } },
    { kind: 'delete', key: { key: 'tags' } },
  ]);
  assert.deepEqual(await cmd('GET greeting\nHGETALL user:1\nTTL temp\nLRANGE queue 0 -1\nZSCORE new m\nEXISTS tags'), [['bye'], ['name', 'Bea', 'age', '31'], ['-1'], ['z'], ['3'], ['0']]);
  assert.ok(Number((await cmd('TTL queue'))[0][0]) > 50); // rewriting a collection keeps its expiry
  // Refused edits change nothing.
  await assert.rejects(apply([{ kind: 'update', key: { key: 'greeting' }, values: { value: 'kept' } }, { kind: 'insert', values: { key: 'new', value: 'x' } }]), /already exists/);
  await assert.rejects(apply([{ kind: 'update', key: { key: 'user:1' }, values: { value: '[1]' } }]), /JSON object/);
  await assert.rejects(apply([{ kind: 'update', key: { key: 'user:1' }, values: { type: 'list' } }]), /change type/);
  await assert.rejects(apply([{ kind: 'update', key: { key: 'queue' }, values: { value: '[]' } }]), /empty collection/);
  assert.deepEqual(await cmd('GET greeting'), [['bye']]);
  await apply([{ kind: 'update', key: { key: 'greeting' }, values: { key: 'hi' } }]);
  assert.deepEqual(await cmd('GET hi'), [['bye']]);

  // A locked connection runs only commands that leave data alone.
  await b.call('connections.lock', { id, locked: true });
  assert.deepEqual(await cmd('GET hi\nTTL hi'), [['bye'], ['-1']]);
  await assert.rejects(cmd('DEL hi'), /read-only/);
  await assert.rejects(cmd('GET hi\nFLUSHALL'), /read-only/);
  await assert.rejects(apply([{ kind: 'delete', key: { key: 'hi' } }]), /read-only/);
  await b.call('connections.lock', { id, locked: false });
  await cmd('FLUSHDB');
});
