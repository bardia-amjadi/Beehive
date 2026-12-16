export interface Settings { theme: 'system' | 'dark' | 'light'; fontSize: number; maxRows: number; pageSize: number; historyLimit: number; checkUpdates: boolean; skippedVersion: string; }
const DEFAULTS: Settings = { theme: 'dark', fontSize: 14, maxRows: 1000, pageSize: 100, historyLimit: 1000, checkUpdates: true, skippedVersion: '' };

export function loadSettings(): Settings {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('beehive.settings') ?? '{}') }; }
  catch { return DEFAULTS; }
}
export function storeSettings(s: Settings) {
  try { localStorage.setItem('beehive.settings', JSON.stringify(s)); } catch { /* preferences only */ }
}
