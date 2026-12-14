// Editor suggestions: context, aliases, foreign-key joins and history.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';

const { outputFiles } = buildSync({ entryPoints: ['apps/desktop/src/suggest.ts'], bundle: true, format: 'esm', write: false });
const { suggest, fromHistory } = await import(`data:text/javascript,${encodeURIComponent(outputFiles[0].text)}`);

const tables = [
  { schema: 'main', name: 'customers', columns: [{ name: 'id', primaryKey: true }, { name: 'name' }] },
  { schema: 'main', name: 'orders', columns: [{ name: 'id' }, { name: 'customer_id' }, { name: 'total' }],
    foreignKeys: [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }] },
  { schema: 'main', name: 'products', columns: [{ name: 'sku' }] },
];
/** "|" marks the cursor. */
const at = (sql, provider = 'sqlite') => suggest(sql.replace('|', ''), sql.indexOf('|'), tables, provider)
  .sort((a, b) => a.group - b.group).map((s) => s.label);

test('tables after FROM, columns of the named tables elsewhere', () => {
  assert.deepEqual(at('SELECT * FROM |'), ['customers', 'orders', 'products']);
  const where = at('SELECT * FROM orders WHERE |');
  assert.ok(where.includes('total') && !where.includes('sku') && where.includes('COUNT'));
  assert.ok(at('SELECT | FROM customers').slice(0, 2).includes('name'));
  // Other statements and text inside strings do not count.
  assert.ok(!at("SELECT * FROM products; SELECT * FROM orders WHERE total = 'x; from customers' AND |").includes('sku'));
});

test('aliases and joins', () => {
  assert.deepEqual(at('SELECT o.| FROM orders o'), ['id', 'customer_id', 'total']);
  assert.equal(at('SELECT * FROM customers c JOIN |')[0], 'orders ON orders.customer_id = c.id');
  assert.equal(at('SELECT * FROM customers c JOIN orders o ON |')[0], 'o.customer_id = c.id');
  assert.ok(at('SELECT * FROM customers JOIN orders o ON o.customer_id = customers.id WHERE |').includes('o.total'));
});

test('statement start and history', () => {
  assert.ok(at('|').includes('sel') && at('|').includes('SELECT'));
  assert.ok(!at('|', 'json').includes('CREATE TABLE'));
  assert.equal(fromHistory('select * fr', ['SELECT * FROM orders']), 'OM orders');
  assert.equal(fromHistory('se', ['select 1']), null);
});
