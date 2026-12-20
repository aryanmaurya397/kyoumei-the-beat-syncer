import { useCallback, useEffect, useState } from 'react';
import { fmt } from '../identity.js';

// Search YouTube (needs the server's API key) or paste a link (always works).
export default function YouTubeSearch({ canControl, control, flash, onAdd, addLabel }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [keyed, setKeyed] = useState(null);

  useEffect(() => {
    fetch('/api/youtube/status').then((r) => r.json()).then((d) => setKeyed(d.search)).catch(() => setKeyed(false));
  }, []);

  const run = useCallback(async (text) => {
    const query = text.trim();
    if (!query) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/api/youtube/search?q=${encodeURIComponent(query)}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setResults(d.results);
      if (!d.results.length) setError('Nothing found');
    } catch (e) {
      setResults([]);
      setError(e.message || 'Search failed');
    } finally {
      setBusy(false);
    }
  }, []);

  // A pasted link resolves immediately; words wait for Enter (each search uses API quota).
  const isLink = /youtu\.?be|^[\w-]{11}$/.test(q.trim());
  useEffect(() => {
    if (!isLink) return;
    const t = setTimeout(() => run(q), 250);
    return () => clearTimeout(t);
  }, [q, isLink, run]);

  return (
    <div className="stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); run(q); }}>
        <input className="grow" type="search" value={q} onChange={(e) => setQ(e.target.value)}
          placeholder={keyed === false ? 'Paste a YouTube link…' : 'Search YouTube or paste a link…'} />
        <button disabled={busy || !q.trim()}>{busy ? '…' : 'Search'}</button>
      </form>
      {keyed === false && !results.length && !error && (
        <p className="muted" style={{ margin: 0 }}>
          Paste any YouTube link to play it. Word search turns on once the server has a YouTube API key.
        </p>
      )}
      {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
      <ul className="list">
        {results.map((r) => (
          <li key={r.id}>
            <img className="thumb" src={`/api/youtube/thumb/${r.id}`} alt="" loading="lazy" />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="ellipsis">{r.title}</div>
              <div className="muted ellipsis">{r.channel}</div>
            </div>
            <span className="muted">{r.duration ? fmt(r.duration) : ''}</span>
            {onAdd ? (
              <button className="small" onClick={() => onAdd(r)}>{addLabel ?? 'Add'}</button>
            ) : (
              <>
                <button className="small" disabled={!canControl} title="Add to Up next"
                  onClick={() => control('enqueue', { youtube: r.id }).then((ok) => ok && flash(`Up next: ${r.title}`))}>+</button>
                <button className="small" disabled={!canControl} onClick={() => control('play', { youtube: r.id })}>▶</button>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
