/** Asks GitHub for the newest release's version.json. No Git and no API token are needed. */
import { spawn } from 'node:child_process';
import type { UpdateInfo } from '../../../../packages/contracts/src/index';
import { BeehiveError } from '../../../../packages/database-core/src/index';

export const REPOSITORY = 'https://github.com/bardia-amjadi/Beehive';
const RELEASES = `${REPOSITORY}/releases/`;
const LIMIT = 64 * 1024;

const parts = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);

export function isNewer(latest: string, current: string) {
  const a = parts(latest), b = parts(current);
  if (!a || !b) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

export async function checkForUpdate(current: string, source = process.env.BEEHIVE_UPDATE_URL ?? `${RELEASES}latest/download/version.json`): Promise<UpdateInfo> {
  const none: UpdateInfo = { current, latest: current, newer: false, notes: '', date: '', url: `${RELEASES}latest` };
  let response: Response;
  try { response = await fetch(source, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'Beehive' } }); }
  catch { throw new BeehiveError('OFFLINE', 'Could not reach GitHub. Check your internet connection.'); }
  if (response.status === 404) return none; // nothing has been released yet
  if (!response.ok) throw new BeehiveError('UPDATE_FAILED', `GitHub answered ${response.status}`);
  const text = await response.text();
  if (text.length > LIMIT) throw new BeehiveError('UPDATE_FAILED', 'The version file is not valid');
  let data: Record<string, unknown>;
  try { data = JSON.parse(text); } catch { throw new BeehiveError('UPDATE_FAILED', 'The version file is not valid'); }
  if (typeof data?.version !== 'string' || !parts(data.version)) throw new BeehiveError('UPDATE_FAILED', 'The version file is not valid');
  const latest = data.version.replace(/^v/, '');
  return {
    current, latest, newer: isNewer(latest, current),
    notes: String(data.notes ?? '').slice(0, 4000), date: String(data.date ?? '').slice(0, 10),
    // The link comes from a download, so only this project's release pages are accepted.
    url: `${RELEASES}tag/v${latest}`,
  };
}

/** Opens a release page in the default browser. */
export function openReleasePage(url: string) {
  if (!url.startsWith(RELEASES) || !/^[\w:/.-]+$/.test(url)) throw new BeehiveError('INVALID_INPUT', 'Only Beehive release pages can be opened');
  const [command, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  spawn(command as string, args as string[], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}
