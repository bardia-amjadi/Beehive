import { useState, type ReactNode } from 'react';
import { Blocks, Code2, Info, Monitor, Moon, Palette, ShieldCheck, Sun, Table2 } from 'lucide-react';
import type { ProviderInfo } from '../../../packages/contracts/src/index';
import { version } from '../../../package.json';
import type { Settings } from './settings';
import { UpdateSettings } from './Update';
import { Hex, PROVIDER_SHORT } from './ui';

const SECTIONS = [
  ['appearance', 'Appearance', Palette], ['editor', 'SQL editor', Code2], ['data', 'Data and history', Table2],
  ['providers', 'Providers', Blocks], ['security', 'Security', ShieldCheck], ['about', 'About', Info],
] as const;

function Row({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return <div className="setting"><div><strong>{title}</strong>{text && <small>{text}</small>}</div>{children}</div>;
}

export function SettingsPage({ settings, providers, onChange }: { settings: Settings; providers: ProviderInfo[]; onChange(s: Settings): void }) {
  const [section, setSection] = useState<(typeof SECTIONS)[number][0]>('appearance');
  const number = (key: 'fontSize' | 'maxRows' | 'pageSize' | 'historyLimit', title: string, text: string, min: number, max: number) => (
    <Row title={title} text={text}>
      <input type="number" aria-label={title} min={min} max={max} defaultValue={settings[key]} key={key}
        onBlur={(e) => {
          const v = Math.min(max, Math.max(min, Math.round(Number(e.target.value))));
          e.target.value = String(v);
          onChange({ ...settings, [key]: v });
        }} />
    </Row>
  );
  return (
    <div className="page settings">
      <nav aria-label="Settings sections">
        <h1>Settings</h1>
        {SECTIONS.map(([id, label, Icon]) => <button key={id} aria-current={section === id} onClick={() => setSection(id)}><Icon size={15} />{label}</button>)}
      </nav>
      <div className="settings-body">
        <h2>{SECTIONS.find((s) => s[0] === section)![1]}</h2>
        {section === 'appearance' && (
          <div className="themes" role="radiogroup" aria-label="Theme">
            {([['dark', 'Dark', Moon], ['light', 'Light', Sun], ['system', 'Match Windows', Monitor]] as const).map(([id, label, Icon]) => (
              <button key={id} role="radio" aria-checked={settings.theme === id} onClick={() => onChange({ ...settings, theme: id })}>
                <span className={`preview ${id}`}><i /><i /><i /></span><span><Icon size={14} />{label}</span>
              </button>
            ))}
          </div>
        )}
        {section === 'editor' && number('fontSize', 'Font size', 'Text size in the SQL editor, in pixels.', 10, 28)}
        {section === 'data' && (
          <>
            {number('maxRows', 'Rows per query result', 'Extra rows are not loaded. Up to 10,000.', 100, 10000)}
            {number('pageSize', 'Data viewer page size', 'Rows fetched per page.', 25, 1000)}
            {number('historyLimit', 'History entries kept', 'Favorites are always kept.', 0, 100000)}
          </>
        )}
        {section === 'providers' && providers.map((p) => (
          <Row key={p.id} title={p.name} text={p.description}>
            <span className="provider-state"><small>{p.version}</small><span className={`badge ${p.installed ? 'good' : 'bad'}`}>{p.installed ? 'Verified' : p.problem}</span>
              <Hex color="#f2b134" filled={p.installed} size={22}>{PROVIDER_SHORT[p.id]}</Hex></span>
          </Row>
        ))}
        {section === 'security' && (
          <>
            <Row title="Passwords" text="Saved in Windows Credential Manager, never in Beehive's own database."><ShieldCheck size={18} /></Row>
            <Row title="Query history" text="Stored unencrypted on this computer. PASSWORD literals are masked; other secrets typed into SQL are not."><ShieldCheck size={18} /></Row>
          </>
        )}
        {section === 'about' && (
          <>
            <div className="about"><Hex color="#f2b134" filled size={64} /><div><h2>Beehive Database Management</h2><p>Version {version}, by CloudPixel</p></div></div>
            <UpdateSettings settings={settings} onChange={onChange} />
          </>
        )}
      </div>
    </div>
  );
}
