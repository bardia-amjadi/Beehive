// SQL Server provider. Runs where a server is available (the Windows build installs one).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { start } from './harness.mjs';

const { outputFiles } = buildSync({ entryPoints: ['packages/database-core/src/plan.ts'], bundle: true, format: 'esm', write: false });
const { sqlServerPlan } = await import(`data:text/javascript,${encodeURIComponent(outputFiles[0].text)}`);

test('SQL Server plan XML becomes a tree', () => {
  const plan = sqlServerPlan('<ShowPlanXML><RelOp NodeId="0" PhysicalOp="Sort" EstimateRows="3" EstimatedTotalSubtreeCost="0.02"><Sort><RelOp NodeId="1" PhysicalOp="Table Scan" EstimateRows="3"><TableScan><Object Database="[d]" Table="[orders]"/></TableScan></RelOp></Sort></RelOp></ShowPlanXML>');
  assert.equal(plan.children[0].title, 'Sort');
  assert.equal(plan.children[0].children[0].target, 'orders');
  assert.equal(plan.children[0].children[0].warning, 'Reads the whole table');
});

const password = process.env.BEEHIVE_MSSQL_PASSWORD;
test('SQL Server end to end', { skip: password ? false : 'set BEEHIVE_MSSQL_PASSWORD' }, async (t) => {
  const b = start();
  t.after(() => b.stop().catch(() => {}));
  const { id } = await b.call('connections.save', { profile: {
    provider: 'sqlserver', name: 'mssql', host: process.env.BEEHIVE_MSSQL_HOST ?? '127.0.0.1', port: Number(process.env.BEEHIVE_MSSQL_PORT ?? 1433),
    database: 'bhtest', username: process.env.BEEHIVE_MSSQL_USER ?? 'sa', ssl: 'require',
  } });
  await b.call('connections.open', { id, password });
  const run = async (sql) => (await b.call('query.execute', { id, sql })).results;
  await run('DROP TABLE IF EXISTS bh_child; DROP TABLE IF EXISTS bh_t');
  await b.call('schema.apply', { id, change: { kind: 'createTable', schema: 'dbo', table: 'bh_t', foreignKeys: [], columns: [
    { name: 'id', type: 'int IDENTITY(1,1)', nullable: false, defaultValue: '', primaryKey: true },
    { name: 'name', type: 'nvarchar(50)', nullable: true, defaultValue: '', primaryKey: false },
    { name: 'price', type: 'decimal(20,4)', nullable: true, defaultValue: '', primaryKey: false },
    { name: 'seen', type: 'datetime2', nullable: true, defaultValue: '', primaryKey: false },
  ] } });
  const apply = (changes) => b.call('data.apply', { id, schema: 'dbo', table: 'bh_t', changes });
  const browse = (extra = {}) => b.call('data.browse', { id, request: { schema: 'dbo', table: 'bh_t', offset: 0, limit: 10, ...extra } });
  await apply([{ kind: 'insert', values: { name: 'کندو', price: '1234567890123456.7891', seen: '2026-12-14 10:20:30' } }, { kind: 'insert', values: { name: 'b' } }]);
  let page = await browse({ sort: { column: 'id', descending: false } });
  assert.deepEqual(page.rows[0].slice(0, 3), ['1', 'کندو', '1234567890123456.7891']); // exact, not rounded
  assert.equal((await browse({ filter: { column: 'name', op: 'contains', value: 'کن' } })).rows.length, 1);
  await apply([{ kind: 'update', key: { id: '2' }, values: { name: 'two' } }]);
  await assert.rejects(apply([{ kind: 'delete', key: { id: '99' } }]), /no longer exists/);
  assert.equal((await run('SELECT name FROM bh_t WHERE id = 2'))[0].rows[0][0], 'two');
  assert.equal((await run('BEGIN'))[0].command, 'BEGIN');
  await run('DELETE FROM bh_t');
  await run('ROLLBACK');
  assert.equal((await run('SELECT COUNT(*) FROM bh_t'))[0].rows[0][0], '2');
  assert.equal((await run('SELECT 1 AS a\nGO\nSELECT 2 AS b')).length, 2);
  await b.call('schema.apply', { id, change: { kind: 'renameColumn', schema: 'dbo', table: 'bh_t', column: 'name', newName: 'title' } });
  const detail = await b.call('schema.table', { id, schema: 'dbo', table: 'bh_t' });
  assert.deepEqual(detail.columns.map((c) => c.name), ['id', 'title', 'price', 'seen']);
  assert.match(JSON.stringify(await b.call('query.plan', { id, sql: 'SELECT * FROM bh_t' })), /bh_t/);
  await run('DROP TABLE bh_t');
});
