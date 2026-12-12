/** Bundles the backend and copies the running Node.js binary in as the Tauri sidecar. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, chmodSync } from 'node:fs';

await import('./build-backend.mjs');
const triple = /host: (\S+)/.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))[1];
const ext = process.platform === 'win32' ? '.exe' : '';
const dir = 'apps/desktop/src-tauri/binaries';
mkdirSync(dir, { recursive: true });
copyFileSync(process.execPath, `${dir}/beehive-node-${triple}${ext}`);
if (!ext) chmodSync(`${dir}/beehive-node-${triple}`, 0o755);
console.log(`Sidecar: Node ${process.version} for ${triple}`);
