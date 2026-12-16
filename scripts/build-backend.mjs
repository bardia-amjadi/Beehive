import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const out = 'apps/desktop/src-tauri/resources/backend';
rmSync(out, { recursive: true, force: true });
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['pg-native', 'cpu-features', '*.node'], logLevel: 'warning', legalComments: 'linked' };

await build({ ...common, entryPoints: ['apps/desktop/backend/src/main.ts'], outfile: `${out}/main.cjs` });

const components = [
  { id: 'sqlite', name: 'SQLite', description: 'Local SQLite database files', entries: ['index', 'host'] },
  { id: 'postgresql', name: 'PostgreSQL', description: 'PostgreSQL servers', entries: ['index'] },
  { id: 'mysql', name: 'MySQL', description: 'MySQL servers', entries: ['index'] },
  { id: 'mariadb', name: 'MariaDB', description: 'MariaDB servers', entries: ['index'] },
  { id: 'cockroachdb', name: 'CockroachDB', description: 'CockroachDB clusters', entries: ['index'] },
  { id: 'tidb', name: 'TiDB', description: 'TiDB clusters', entries: ['index'] },
  { id: 'redshift', name: 'Amazon Redshift', description: 'Amazon Redshift warehouses', entries: ['index'] },
  { id: 'sqlserver', name: 'SQL Server', description: 'Microsoft SQL Server and Azure SQL', entries: ['index'] },
  { id: 'csv', name: 'CSV files', description: 'Query and edit CSV and TSV files', entries: ['index', 'host'] },
  { id: 'parquet', name: 'Parquet files', description: 'Query and edit Parquet files', entries: ['index', 'host'] },
  { id: 'redis', name: 'Redis', description: 'Redis servers: browse and edit keys, run commands', entries: ['index'] },
  { id: 'json', name: 'JSON files', description: 'Query and edit JSON data', entries: ['index', 'host'] },
  { id: 'excel', name: 'Excel files', description: 'Query and edit .xlsx sheets', entries: ['index', 'host'] },
];
for (const { entries, ...meta } of components) {
  const dir = `${out}/providers/${meta.id}`;
  const files = {};
  for (const entry of entries) {
    await build({ ...common, entryPoints: [`providers/${meta.id}/src/${entry}.ts`], outfile: `${dir}/${entry}.cjs` });
    files[`${entry}.cjs`] = createHash('sha256').update(readFileSync(path.join(dir, `${entry}.cjs`))).digest('hex');
  }
  const size = Object.keys(files).reduce((n, f) => n + readFileSync(path.join(dir, f)).length, 0);
  writeFileSync(`${dir}/component.json`, JSON.stringify(
    { ...meta, version, apiVersion: 1, platforms: ['windows-x64'], dependencies: [], size, files }, null, 2));
}
console.log(`Backend and ${components.length} providers built (v${version})`);
