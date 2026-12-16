// package.json holds the authoritative version; everything else must match it.
import { readFileSync } from 'node:fs';
const want = JSON.parse(readFileSync('package.json', 'utf8')).version;
const found = {
  'apps/desktop/package.json': JSON.parse(readFileSync('apps/desktop/package.json', 'utf8')).version,
  'apps/desktop/src-tauri/Cargo.toml': /^version = "(.+)"/m.exec(readFileSync('apps/desktop/src-tauri/Cargo.toml', 'utf8'))?.[1],
  'apps/installer/package.json': JSON.parse(readFileSync('apps/installer/package.json', 'utf8')).version,
  'apps/installer/src-tauri/Cargo.toml': /^version = "(.+)"/m.exec(readFileSync('apps/installer/src-tauri/Cargo.toml', 'utf8'))?.[1],
};
const bad = Object.entries(found).filter(([, v]) => v !== want);
if (bad.length) { console.error(`Expected version ${want}:`, Object.fromEntries(bad)); process.exit(1); }
console.log(`Version ${want} is consistent`);
