/** Internal component registry: loads only CloudPixel provider folders whose files match their manifest. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ProviderId, ProviderInfo } from '../../../../packages/contracts/src/index';
import { BeehiveError, type Provider } from '../../../../packages/database-core/src/index';

export const API_VERSION = 1;
const KNOWN: ProviderId[] = ['sqlite', 'postgresql', 'mysql', 'mariadb', 'json', 'excel'];

function inspect(root: string, id: ProviderId): ProviderInfo {
  const dir = path.join(root, id);
  const info: ProviderInfo = { id, name: id, description: '', version: '', installed: false };
  if (!existsSync(path.join(dir, 'component.json'))) return { ...info, problem: 'Not installed' };
  try {
    const m = JSON.parse(readFileSync(path.join(dir, 'component.json'), 'utf8'));
    Object.assign(info, { name: m.name, description: m.description, version: m.version });
    if (m.id !== id || m.apiVersion !== API_VERSION) return { ...info, problem: 'Incompatible component version' };
    for (const [file, hash] of Object.entries(m.files as Record<string, string>)) {
      const actual = createHash('sha256').update(readFileSync(path.join(dir, path.basename(file)))).digest('hex');
      if (actual !== hash) return { ...info, problem: `Integrity check failed: ${file}` };
    }
    return { ...info, installed: true };
  } catch {
    return { ...info, problem: 'Component manifest is unreadable' };
  }
}

export class Registry {
  private loaded = new Map<ProviderId, Provider>();
  constructor(private root: string) {}
  list() { return KNOWN.map((id) => inspect(this.root, id)); }
  load(id: ProviderId): Provider {
    let provider = this.loaded.get(id);
    if (!provider) {
      const info = KNOWN.includes(id) ? inspect(this.root, id) : undefined;
      if (!info?.installed) throw new BeehiveError('PROVIDER_UNAVAILABLE', info?.problem ?? 'Unknown provider');
      provider = require(path.join(this.root, id, 'index.cjs')).provider as Provider;
      this.loaded.set(id, provider);
    }
    return provider;
  }
}
