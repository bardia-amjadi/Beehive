// Schema changes against real databases, through the built sidecar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, openSync } from 'node:fs';
import path from 'node:path';
import { start, targets } from './harness.mjs';

const col = (name, type, extra) => ({ name, type, nullable: true, defaultValue: '', primaryKey: false, ...extra });

for (const target of targets()) {
  test(`${target.name} schema management`, { skip: target.skip }, async (t) => {
    const b = start();
    t.after(() => b.stop().catch(() => {}));
    const profile = target.profile(b.dir);
    if (profile.file) closeSync(openSync(profile.file, 'w'));
    const { id } = await b.call('connections.save', { profile });
    await b.call('connections.open', { id, password: target.password });
    const schema = target.schema;
    const run = (sql) => b.call('query.execute', { id, sql });
    const apply = (table, change) => b.call('schema.apply', { id, change: { schema, table, ...change } });
    const describe = (table) => b.call('schema.table', { id, schema, table });
    await run('DROP TABLE IF EXISTS bh_item; DROP TABLE IF EXISTS bh_items; DROP TABLE IF EXISTS bh_owner');

    await apply('bh_owner', { kind: 'createTable', columns: [col('id', 'INTEGER', { primaryKey: true })], foreignKeys: [] });
    await apply('bh_item', {
      kind: 'createTable',
      columns: [col('id', 'INTEGER', { primaryKey: true }), col('owner_id', 'INTEGER'), col('label', 'VARCHAR(40)', { nullable: false, defaultValue: "'a;b'" })],
      foreignKeys: [{ columns: ['owner_id'], refTable: 'bh_owner', refColumns: ['id'], onDelete: 'CASCADE' }],
    });
    assert.equal((await describe('bh_item')).foreignKeys[0].refTable, 'bh_owner');
    const diagram = await b.call('schema.diagram', { id, schema });
    assert.equal(diagram.tables.find((x) => x.name === 'bh_item').foreignKeys[0].refTable, 'bh_owner');
    assert.equal(diagram.truncated, false);

    await apply('bh_item', { kind: 'addColumn', column: col('qty', 'INTEGER', { defaultValue: '1' }) });
    await apply('bh_item', { kind: 'renameColumn', column: 'qty', newName: 'amount' });
    await apply('bh_item', { kind: 'createIndex', name: 'bh_item_label', columns: ['label'], unique: true });
    let d = await describe('bh_item');
    assert.ok(d.columns.some((c) => c.name === 'amount'));
    assert.ok(d.indexes.some((i) => i.name === 'bh_item_label' && i.unique));
    await apply('bh_item', { kind: 'dropIndex', name: 'bh_item_label' });
    await apply('bh_item', { kind: 'dropColumn', column: 'amount' });

    if (target.full) {
      await apply('bh_item', { kind: 'alterColumn', column: col('label', 'VARCHAR(80)') });
      await apply('bh_item', { kind: 'addConstraint', name: 'bh_positive', type: 'check', columns: [], expression: 'id > 0' });
      d = await describe('bh_item');
      assert.match(d.columns.find((c) => c.name === 'label').type, /80/);
      assert.ok(d.constraints.some((c) => c.name === 'bh_positive'));
      await apply('bh_item', { kind: 'dropConstraint', name: 'bh_positive', type: 'check' });
      await apply('bh_item', { kind: 'dropConstraint', name: d.foreignKeys[0].name, type: 'foreign key' });
      assert.equal((await describe('bh_item')).foreignKeys.length, 0);
    } else {
      await assert.rejects(apply('bh_item', { kind: 'alterColumn', column: col('label', 'TEXT') }), { code: 'UNSUPPORTED' });
    }
    await assert.rejects(apply('bh_item', { kind: 'addColumn', column: col('x', 'INTEGER); DROP TABLE bh_owner; --') }), { code: 'INVALID_INPUT' });
    await apply('bh_item', { kind: 'renameTable', newName: 'bh_items' });
    await apply('bh_items', { kind: 'dropTable' });
    await apply('bh_owner', { kind: 'dropTable' });
    assert.ok(!(await b.call('schema.tables', { id })).some((x) => /^bh_(item|owner)/.test(x.name)));
    await b.stop();
  });
}
