import { useCallback, useEffect, useState } from 'react';
import { fmt } from '../identity.js';

// Paste a YouTube link to play a song the library doesn't have.
export default function YouTubeSearch({ canControl, control, flash, onAdd, addLabel }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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
      setError(e.message || 'Could not open that link');
    } finally {
      setBusy(false);
    }
  }, []);

  // A pasted link resolves immediately.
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
          placeholder="Paste a YouTube link…" aria-label="YouTube link" />
        <button disabled={busy || !q.trim()}>{busy ? '…' : 'Find'}</button>
      </form>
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
