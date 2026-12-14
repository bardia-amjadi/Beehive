import { useEffect, useState } from 'react';
import { Clock3, Search, SquarePen, Star, Trash2 } from 'lucide-react';
import type { HistoryEntry } from '../../../packages/contracts/src/index';
import { api, errorText, type Connection } from './api';
import { Confirm, type Question } from './Modal';
import { Empty, Hex, IconButton } from './ui';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export function History({ connections, onReuse }: { connections: Connection[]; onReuse(e: HistoryEntry): void }) {
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<HistoryEntry[]>([]);
  const [only, setOnly] = useState('all');
  const [picked, setPicked] = useState<number>();
  const [error, setError] = useState('');
  const [question, setQuestion] = useState<Question>();
  const load = () => api.history(search).then(setItems, (e) => setError(errorText(e)));
  useEffect(() => { void load(); }, [search]);
  const shown = items.filter((i) => only === 'all' || (only === 'favorites' ? i.favorite : i.status === only));
  const current = shown.find((i) => i.id === picked) ?? shown[0];
  const connection = connections.find((c) => c.id === current?.connectionId);

  return (
    <div className="page split">
      <div className="list">
        <div className="page-head"><h1>History</h1><span className="spacer" />
          <IconButton icon={Trash2} label="Clear history, keeping favorites" onClick={() => setQuestion({
            title: 'Clear history?', body: 'Every query that is not a favorite will be removed.', action: 'Clear history',
            run: () => void api.clearHistory().then(load),
          })} />
        </div>
        <div className="search"><Search size={14} /><input placeholder="Search SQL" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <div className="segments" role="tablist">
          {[['all', 'All'], ['ok', 'Succeeded'], ['error', 'Failed'], ['favorites', 'Favorites']].map(([k, label]) => (
            <button key={k} role="tab" aria-selected={only === k} onClick={() => setOnly(k)}>{label}</button>
          ))}
        </div>
        {error && <p className="bad">{error}</p>}
        <ul>
          {shown.map((i, n) => (
            <li key={i.id}>
              {(n === 0 || day(shown[n - 1].startedAt) !== day(i.startedAt)) && <h3>{day(i.startedAt)}</h3>}
              <button className="entry" aria-current={current?.id === i.id} onClick={() => setPicked(i.id)}>
                <i className={i.status === 'ok' ? 'dot good' : 'dot bad'} />
                <code>{i.sql.replace(/\s+/g, ' ').slice(0, 90)}</code>
                {i.favorite && <Star size={12} className="starred" />}
                <time>{time(i.startedAt)}</time>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {current ? (
        <div className="detail">
          <div className="page-head">
            <Hex color={connection?.color ?? '#667'} filled size={22} />
            <div><strong>{current.connectionName}</strong><small>{day(current.startedAt)} at {time(current.startedAt)}, {current.durationMs} ms</small></div>
            <span className="spacer" />
            <button onClick={() => void api.favorite(current.id, !current.favorite).then(load)}>
              <Star size={15} className={current.favorite ? 'starred' : ''} />{current.favorite ? 'Favorited' : 'Favorite'}
            </button>
            <button className="primary" disabled={!connection} onClick={() => onReuse(current)}><SquarePen size={15} />Open in editor</button>
          </div>
          {current.error && <pre className="notice bad">{current.error}</pre>}
          <pre className="code">{current.sql}</pre>
        </div>
      ) : <Empty icon={Clock3} title="Nothing to show">Queries you run are listed here.</Empty>}
      {question && <Confirm q={question} onClose={() => setQuestion(undefined)} />}
    </div>
  );
}
