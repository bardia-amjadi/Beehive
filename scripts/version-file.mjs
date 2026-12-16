/** Writes dist/version.json, the file every release carries and the app checks on start. */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const changelog = readFileSync('CHANGELOG.md', 'utf8');
// The first section of the changelog describes this release.
const notes = (changelog.split(/^## /m)[1] ?? '').split('\n').slice(1).join('\n').trim();
mkdirSync('dist', { recursive: true });
const files = readdirSync('dist', { withFileTypes: true })
  .filter((f) => f.isFile() && /\.(exe|zip)$/.test(f.name))
  .map((f) => ({ name: f.name, sha256: createHash('sha256').update(readFileSync(`dist/${f.name}`)).digest('hex') }));
writeFileSync('dist/version.json', JSON.stringify({ version, date: new Date().toISOString().slice(0, 10), notes, files }, null, 2) + '\n');
writeFileSync('dist/SHA256SUMS.txt', files.map((f) => `${f.sha256}  ${f.name}\n`).join(''));
writeFileSync('dist/notes.md', notes + '\n');
console.log(`version.json written for ${version} with ${files.length} file(s)`);
