import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import { Check, FolderOpen, Minus, TriangleAlert, X } from 'lucide-react';

interface Provider { id: string; name: string; description: string; size: number; }
interface Info { version: string; uninstall: boolean; folder: string; installed: { version: string; components: string[] } | null; providers: Provider[]; }
type Step = 'welcome' | 'options' | 'working' | 'done';

const SHORT: Record<string, string> = { sqlite: 'SL', postgresql: 'PG', mysql: 'My', mariadb: 'Ma', sqlserver: 'MS', json: '{ }', excel: 'XL', cockroachdb: 'CR', tidb: 'Ti', redshift: 'RS', csv: 'CS', parquet: 'PQ', redis: 'Rd' };
/** Cell positions of the honeycomb, in the order the providers are listed. */
const CELLS = [[0.5, 0], [1.5, 0], [0, 1], [1, 1], [2, 1], [0.5, 2], [1.5, 2]];

function Comb({ providers, chosen, progress }: { providers: Provider[]; chosen: string[]; progress: number }) {
  let filled = 0;
  return (
    <svg className="comb" viewBox="0 -2 216 198" aria-hidden="true">
      {providers.map((p, i) => {
        const [col, row] = CELLS[i % CELLS.length];
        const x = col * 68 + 4, y = row * 59;
        const on = chosen.includes(p.id);
        // While installing, the chosen cells fill one after another.
        const lit = on && (progress < 0 || filled++ < Math.ceil(progress * chosen.length));
        return (
          <g key={p.id} transform={`translate(${x} ${y})`} className={lit ? 'lit' : on ? 'on' : ''}>
            <path d="M36 2 68 20.500v37L36 76 4 57.500v-37Z" />
            <text x="36" y="44">{SHORT[p.id] ?? p.id.slice(0, 2)}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function Setup() {
  const [info, setInfo] = useState<Info>();
  const [step, setStep] = useState<Step>('welcome');
  const [chosen, setChosen] = useState<string[]>([]);
  const [folder, setFolder] = useState('');
  const [desktop, setDesktop] = useState(true);
  const [removeData, setRemoveData] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    invoke<Info>('info').then((i) => {
      setInfo(i);
      setFolder(i.folder);
      setChosen(i.installed?.components ?? i.providers.map((p) => p.id));
    }, (e) => setError(String(e)));
    const stop = listen<number>('progress', (e) => setProgress(e.payload));
    return () => { void stop.then((f) => f()); };
  }, []);

  const run = async (back: Step, work: () => Promise<unknown>) => {
    setError(''); setProgress(0); setStep('working');
    try { await work(); setStep('done'); }
    catch (e) { setError(String(e)); setStep(back); }
  };
  const install = () => run('options', () => invoke('install', { folder, components: chosen, desktop }));
  const window_ = () => getCurrentWindow();
  const updating = !!info?.installed;
  const verb = updating ? (info.installed!.version === info.version ? 'Repair' : 'Update') : 'Install';
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  return (
    <div className="setup">
      <header data-tauri-drag-region>
        <span data-tauri-drag-region>Beehive Setup</span>
        <button aria-label="Minimize" onClick={() => void window_().minimize()}><Minus size={15} /></button>
        <button aria-label="Close" className="close" disabled={step === 'working'} onClick={() => void window_().close()}><X size={15} /></button>
      </header>
      <aside>
        <Comb providers={info?.providers ?? []} chosen={info?.uninstall ? [] : chosen} progress={step === 'working' ? progress : -1} />
        <p>Beehive Database Management<small>by CloudPixel{info && `, version ${info.version}`}</small></p>
      </aside>
      <main>
        {error && <p className="error" role="alert"><TriangleAlert size={16} />{error}</p>}

        {info?.uninstall && step === 'welcome' && <>
          <h1>Remove Beehive</h1>
          <p>The program and its shortcuts will be removed. Your databases and files are not touched.</p>
          <label className="row"><input type="checkbox" checked={removeData} onChange={(e) => setRemoveData(e.target.checked)} />
            <span><strong>Also delete saved connections and query history</strong><small>Leave this off if you may install Beehive again.</small></span></label>
          <footer><button onClick={() => void window_().close()}>Keep Beehive</button>
            <button className="danger" onClick={() => void run('welcome', () => invoke('uninstall', { removeData }))}>Uninstall</button></footer>
        </>}

        {info && !info.uninstall && step === 'welcome' && <>
          <h1>{updating ? `${verb} Beehive` : 'Set up Beehive'}</h1>
          <p>{updating ? `Version ${info.installed!.version} is installed. Your connections and history are kept.`
            : 'One place for your databases: browse, query and edit them. Installs for your Windows account only.'}</p>
          <footer><button onClick={() => setStep('options')}>Choose databases and folder</button>
            <button className="primary" disabled={!chosen.length} onClick={() => void install()}>{verb} now</button></footer>
        </>}

        {info && step === 'options' && <>
          <h1>What to install</h1>
          <div className="providers">
            {info.providers.map((p) => (
              <label key={p.id} className="row"><input type="checkbox" checked={chosen.includes(p.id)} onChange={() => toggle(p.id)} />
                <span><strong>{p.name}</strong><small>{p.description}</small></span></label>
            ))}
          </div>
          <div className="folder">
            <label htmlFor="folder">Folder</label>
            <input id="folder" value={folder} disabled={updating} onChange={(e) => setFolder(e.target.value)} />
            <button disabled={updating} onClick={async () => { const picked = await open({ directory: true }); if (typeof picked === 'string') setFolder(`${picked.replace(/[\\/]+$/, '')}\\Beehive`); }}><FolderOpen size={15} />Browse</button>
          </div>
          <label className="row"><input type="checkbox" checked={desktop} onChange={(e) => setDesktop(e.target.checked)} /><span><strong>Add a desktop shortcut</strong></span></label>
          <footer><button onClick={() => setStep('welcome')}>Back</button>
            <button className="primary" disabled={!chosen.length || !folder} onClick={() => void install()}>{verb}</button></footer>
        </>}

        {step === 'working' && <>
          <h1>{info?.uninstall ? 'Removing Beehive' : `${updating ? 'Updating' : 'Installing'} Beehive`}</h1>
          <div className="bar" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${progress * 100}%` }} /></div>
          <p className="percent">{info?.uninstall ? 'One moment' : `${Math.round(progress * 100)}%`}</p>
        </>}

        {step === 'done' && <>
          <h1><Check size={26} />{info?.uninstall ? 'Beehive was removed' : 'Beehive is ready'}</h1>
          <p>{info?.uninstall ? 'You can close this window.' : 'Find it in the Start menu whenever you need it.'}</p>
          <footer><button onClick={() => void window_().close()}>Close</button>
            {!info?.uninstall && <button className="primary" onClick={() => void invoke('launch', { folder }).catch((e) => setError(String(e)))}>Open Beehive</button>}</footer>
        </>}
      </main>
    </div>
  );
}
