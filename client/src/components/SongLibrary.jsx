import { useEffect, useMemo, useRef, useState } from 'react';
import { coverUrl, fmt, getAdminToken, getName, matches } from '../identity.js';
import { addUploads, clearUploads, deleteSong, editSong, retryUploads, signIn, signOut, useUploads, useUser } from '../account.js';

const PAGE = 100;

// The shared library: search, play, add songs, and edit the ones you uploaded.
//   onPlay(song, list) – omit to hide play buttons;  onQueue(song) – "Up next" inside a room
export default function SongLibrary({ songs, currentId, onPlay, onQueue, canPlay = true, flash }) {
  const user = useUser();
  const isHost = !!getAdminToken('global');
  const [query, setQuery] = useState('');
  const [mine, setMine] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => setLimit(PAGE), [query, mine]);

  const onlyMine = mine && !!user;
  const list = useMemo(() => {
    const base = onlyMine ? songs.filter((s) => s.ownerId === user.id) : songs;
    return query.trim() ? base.filter(matches(query)) : base;
  }, [songs, query, onlyMine, user]);
  const canEdit = (s) => s.global && (isHost || (!!user && s.ownerId === user.id));

  const remove = async (s) => {
    if (!confirm(`Delete "${s.title}" for everyone?`)) return;
    try { await deleteSong(s.id); flash(`Deleted: ${s.title}`); } catch (e) { flash(e.message); }
  };

  return (
    <div className="stack">
      <div className="row lib-bar">
        <input className="grow" type="search" placeholder={`Search ${songs.length} songs…`} aria-label="Search songs"
          value={query} onChange={(e) => setQuery(e.target.value)} />
        {user && <button className={mine ? 'primary' : ''} aria-pressed={mine} onClick={() => setMine(!mine)}>My songs</button>}
        <button onClick={() => setAdding(!adding)} aria-expanded={adding}>{adding ? 'Close' : '+ Add songs'}</button>
      </div>
      {adding && (user || isHost ? <Uploader flash={flash} user={user} /> : <SignIn />)}
      <UploadStatus />

      {!list.length && (
        <p className="muted">{query ? 'No song matches that.' : onlyMine ? 'You haven’t added any songs yet.' : 'No songs yet. Add the first one.'}</p>
      )}
      <ul className="list">
        {list.slice(0, limit).map((s) => (editing === s.id ? (
          <EditRow key={s.id} s={s} flash={flash} onDone={() => setEditing(null)} />
        ) : (
          <li key={s.id} className={s.id === currentId ? 'current' : ''}>
            <button className="song-hit" disabled={!onPlay || !canPlay} onClick={() => onPlay(s, list)} aria-label={`Play ${s.title}`}>
              {coverUrl(s, 'sm') ? <img className="cover-sm" src={coverUrl(s, 'sm')} alt="" loading="lazy" /> : <span className="cover-sm" />}
              <span className="grow" style={{ minWidth: 0 }}>
                <span className="ellipsis" style={{ display: 'block' }}>{s.title}</span>
                <span className="muted ellipsis" style={{ display: 'block' }}>
                  {[s.source === 'youtube' && 'YouTube', s.artist, s.ownerName && `added by ${s.ownerName}`].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="muted">{s.duration ? fmt(s.duration) : '…'}</span>
            </button>
            {onQueue && <button className="small" disabled={!canPlay} title="Add to Up next" aria-label={`Add ${s.title} to Up next`} onClick={() => onQueue(s)}>+</button>}
            {canEdit(s) && <button className="small" onClick={() => setEditing(s.id)} aria-label={`Edit ${s.title}`}>Edit</button>}
            {canEdit(s) && <button className="small danger" onClick={() => remove(s)} aria-label={`Delete ${s.title}`}>✕</button>}
          </li>
        )))}
      </ul>
      {list.length > limit && <button className="small" onClick={() => setLimit((l) => l + PAGE)}>Show more ({limit} of {list.length})</button>}
    </div>
  );
}

function EditRow({ s, flash, onDone }) {
  const [title, setTitle] = useState(s.title);
  const [artist, setArtist] = useState(s.artist ?? '');
  const save = async (e) => {
    e.preventDefault();
    try { await editSong(s.id, { title, artist }); onDone(); } catch (err) { flash(err.message); }
  };
  return (
    <li>
      <form className="row grow" onSubmit={save}>
        <input className="grow" autoFocus aria-label="Title" placeholder="Title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <input className="grow" aria-label="Artist" placeholder="Artist" value={artist} maxLength={200} onChange={(e) => setArtist(e.target.value)} />
        <button className="small primary" disabled={!title.trim()}>Save</button>
        <button className="small" type="button" onClick={onDone}>Cancel</button>
      </form>
    </li>
  );
}

function SignIn() {
  const [name, setName] = useState(getName);
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try { await signIn(name, pin); } catch (x) { setErr(x.message); setBusy(false); }
  };
  return (
    <form className="stack lib-panel" onSubmit={submit}>
      <div className="muted">Pick a name and a PIN to add songs. Use the same two on another phone to edit your songs there. A lost PIN can’t be recovered.</div>
      <div className="row">
        <input className="grow" aria-label="Name" placeholder="Name" value={name} maxLength={30} autoComplete="username" onChange={(e) => setName(e.target.value)} />
        <input className="grow" aria-label="PIN" placeholder="PIN (4 to 8 digits)" type="password" inputMode="numeric" autoComplete="current-password" maxLength={8}
          value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        <button className="primary" disabled={busy || !name.trim() || pin.length < 4}>Continue</button>
      </div>
      {err && <div className="error">{err}</div>}
    </form>
  );
}

function Uploader({ flash, user }) {
  const ref = useRef(null);
  const [over, setOver] = useState(false);
  const add = (files) => { if (files.length && !addUploads(files)) flash('No audio files selected'); };
  return (
    <div className="stack">
      <button className={`dropzone ${over ? 'over' : ''}`} onClick={() => ref.current.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        <strong style={{ color: 'var(--upload)' }}>Choose songs</strong>
        <span className="muted" style={{ display: 'block' }}>Pick as many as you like, up to 60 MB each. Keep this page open until they finish.</span>
      </button>
      <input ref={ref} type="file" accept="audio/*" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      {user && <div className="row muted">Signed in as {user.name} <button className="small ghost" onClick={signOut}>Sign out</button></div>}
    </div>
  );
}

function UploadStatus() {
  const items = useUploads();
  if (!items.length) return null;
  const n = (st) => items.filter((i) => i.state === st).length;
  const left = n('wait') + n('up');
  const failed = items.filter((i) => i.state === 'fail');
  const pct = items.reduce((a, i) => a + (i.state === 'wait' ? 0 : i.state === 'up' ? i.pct : 100), 0) / items.length;
  return (
    <div className="stack lib-panel" role="status">
      <div className="row spread">
        <span>{left ? `Uploading ${items.length - left + 1} of ${items.length}` : [
          `${n('ok')} added`, n('dup') && `${n('dup')} already in the library`, failed.length && `${failed.length} failed`].filter(Boolean).join(', ')}</span>
        {!left && <button className="small ghost" onClick={clearUploads}>Dismiss</button>}
      </div>
      {left > 0 && <div className="progress"><div style={{ width: `${pct}%`, background: 'var(--upload)' }} /></div>}
      {items.filter((i) => i.state === 'up').map((i) => <div key={i.key} className="muted ellipsis">{i.name} · {i.pct}%</div>)}
      {failed.slice(0, 20).map((i) => <div key={i.key} className="error ellipsis">{i.name}: {i.error}</div>)}
      {!left && failed.length > 0 && <button className="small" onClick={retryUploads}>Retry failed</button>}
    </div>
  );
}
