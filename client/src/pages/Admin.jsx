import { useMemo, useRef, useState } from 'react';
import { fmt, getAdminToken, matches } from '../identity.js';
import YouTubeSearch from '../components/YouTubeSearch.jsx';

// Upload songs, build playlists, delete songs. Used for one room (code = 6 digits)
// and for the default library (code = 'global').
//   library  – what this admin owns (songs + playlists)
//   pickable – songs that can be put in a playlist (room: own + default songs)
const BATCH_BYTES = 80 * 1024 * 1024; // Cloudflare rejects requests over 100 MB
const BATCH_FILES = 25;
const PAGE = 100;


function sendBatch(code, token, files, onBytes) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/rooms/${code}/songs`);
    xhr.setRequestHeader('x-admin-token', token);
    xhr.upload.onprogress = (e) => onBytes(e.loaded);
    xhr.onload = () => {
      try {
        if (xhr.status !== 200) throw new Error();
        resolve(JSON.parse(xhr.responseText));
      } catch {
        reject(new Error(xhr.status === 413 ? 'Batch too large' : 'Upload failed'));
      }
    };
    xhr.onerror = () => reject(new Error('Upload failed'));
    xhr.send(fd);
  });
}

export default function Admin({ code, title, note, library, pickable, flash, onChange }) {
  const token = getAdminToken(code);
  const fileRef = useRef(null);
  const [progress, setProgress] = useState(null); // { pct, done, total }
  const [over, setOver] = useState(false);
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState(null);
  const [songQuery, setSongQuery] = useState('');
  const [songLimit, setSongLimit] = useState(PAGE);

  const api = async (method, path, body) => {
    const res = await fetch(`/api/rooms/${code}${path}`, {
      method,
      headers: { 'x-admin-token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) flash(data.error || 'Request failed');
    else onChange?.();
    return res.ok ? data : null;
  };

  async function upload(fileList) {
    const files = [...fileList].filter((f) => /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm)$/i.test(f.name));
    if (!files.length) return flash('No audio files selected');
    // Split into batches so a big selection (hundreds of songs) uploads in pieces.
    const batches = [];
    let cur = [], size = 0;
    for (const f of files) {
      if (cur.length && (size + f.size > BATCH_BYTES || cur.length >= BATCH_FILES)) {
        batches.push(cur);
        cur = [];
        size = 0;
      }
      cur.push(f);
      size += f.size;
    }
    if (cur.length) batches.push(cur);

    const totalBytes = files.reduce((a, f) => a + f.size, 0);
    let sentBytes = 0, added = 0, failed = 0, done = 0;
    setProgress({ pct: 0, done: 0, total: files.length });
    for (const batch of batches) {
      const batchBytes = batch.reduce((a, f) => a + f.size, 0);
      try {
        const r = await sendBatch(code, token, batch, (loaded) =>
          setProgress({ pct: Math.round(((sentBytes + loaded) / totalBytes) * 100), done, total: files.length }));
        added += r.added.length;
        failed += r.failed.length;
      } catch (e) {
        failed += batch.length;
        flash(`${e.message}: ${batch.length} file(s) skipped`);
      }
      sentBytes += batchBytes;
      done += batch.length;
      setProgress({ pct: Math.round((sentBytes / totalBytes) * 100), done, total: files.length });
      onChange?.();
    }
    setProgress(null);
    flash(failed ? `${added} added, ${failed} skipped (not audio, unreadable or too big)` : `${added} song(s) added`);
  }

  async function createPlaylist(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    const r = await api('POST', '/playlists', { name: newName });
    if (r) { setNewName(''); setEditing(r.id); }
  }

  // YouTube video -> song in this library (and straight into the playlist being edited, if any).
  async function addYoutube(r) {
    const res = await api('POST', '/youtube', { youtube: r.id });
    if (!res) return;
    const pl = library.playlists.find((p) => p.id === editing);
    if (pl && !pl.songIds.includes(res.id)) await setPlaylistSongs(pl, [...pl.songIds, res.id]);
    flash(pl ? `Added to “${pl.name}”: ${r.title}` : `Added: ${r.title}`);
  }

  const editingPl = library.playlists.find((p) => p.id === editing);
  const pickableById = useMemo(() => new Map(pickable.map((s) => [s.id, s])), [pickable]);
  const setPlaylistSongs = (pl, ids) => api('PATCH', `/playlists/${pl.id}`, { songIds: ids });
  const toggleInPlaylist = (pl, id) =>
    setPlaylistSongs(pl, pl.songIds.includes(id) ? pl.songIds.filter((x) => x !== id) : [...pl.songIds, id]);
  const move = (pl, i, d) => {
    const ids = [...pl.songIds];
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setPlaylistSongs(pl, ids);
  };

  // While editing a playlist, the list shows every pickable song; otherwise only this admin's own songs.
  const songSource = editingPl ? pickable : library.songs;
  const filteredSongs = useMemo(
    () => (songQuery.trim() ? songSource.filter(matches(songQuery)) : songSource),
    [songSource, songQuery],
  );
  const ownIds = useMemo(() => new Set(library.songs.map((s) => s.id)), [library.songs]);

  return (
    <section className="card stack">
      <div className="row spread">
        <h2 style={{ margin: 0 }}>{title}</h2>
        <span className="badge admin">admin</span>
      </div>
      {note && <div className="muted">{note}</div>}

      <div
        className={`dropzone ${over ? 'over' : ''}`}
        onClick={() => !progress && fileRef.current.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!progress) upload(e.dataTransfer.files); }}
      >
        <input ref={fileRef} type="file" accept="audio/*" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
        {progress === null ? (
          <>
            <strong style={{ color: 'var(--upload)' }}>Upload songs</strong>
            <div className="muted">Drop audio files here or tap to pick (mp3, m4a, ogg, wav, flac). Hundreds at once is fine.</div>
          </>
        ) : (
          <div className="stack" style={{ gap: '.4rem' }}>
            <div>Uploading {progress.done} / {progress.total} · {progress.pct}%</div>
            <div className="progress"><div style={{ width: `${progress.pct}%`, background: 'var(--upload)' }} /></div>
          </div>
        )}
      </div>

      <details className="yt-add">
        <summary><strong>Add from YouTube</strong> <span className="muted">· {editingPl ? `goes into “${editingPl.name}”` : 'pick a playlist below with Edit to add straight into it'}</span></summary>
        <div style={{ marginTop: '.6rem' }}>
          <YouTubeSearch onAdd={addYoutube} addLabel={editingPl ? '+ Playlist' : '+ Add'} />
        </div>
      </details>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
        {/* Playlists */}
        <div className="stack">
          <h3 style={{ fontSize: '1rem' }}>Playlists · {library.playlists.length}</h3>
          <form className="row" onSubmit={createPlaylist}>
            <input className="grow" placeholder="New playlist name" value={newName} maxLength={60} onChange={(e) => setNewName(e.target.value)} />
            <button disabled={!newName.trim()}>Create</button>
          </form>
          <ul className="list" style={{ maxHeight: 260, overflowY: 'auto' }}>
            {library.playlists.map((p) => (
              <li key={p.id} className={editing === p.id ? 'current' : ''}>
                <span className="pl-tag" style={{ background: `var(--pl-${p.accent})` }} />
                <span className="grow ellipsis">{p.name} <span className="muted">· {p.songIds.length}</span></span>
                <button className="small" onClick={() => setEditing(editing === p.id ? null : p.id)}>{editing === p.id ? 'Done' : 'Edit'}</button>
                <button className="small danger" onClick={() => confirm(`Delete playlist "${p.name}"? Songs stay.`) && api('DELETE', `/playlists/${p.id}`)}>✕</button>
              </li>
            ))}
          </ul>
          {editingPl && (
            <div className="stack">
              <div className="row spread">
                <span className="muted">Order of “{editingPl.name}”</span>
                {editingPl.songIds.length > 0 && (
                  <button className="small danger" onClick={() => confirm('Remove all songs from this playlist?') && setPlaylistSongs(editingPl, [])}>Clear</button>
                )}
              </div>
              <ul className="list" style={{ maxHeight: 300, overflowY: 'auto' }}>
                {editingPl.songIds.slice(0, 300).map((id, i) => (
                  <li key={id}>
                    <span className="grow ellipsis">{i + 1}. {pickableById.get(id)?.title ?? '(deleted)'}</span>
                    <button className="small" onClick={() => move(editingPl, i, -1)} disabled={i === 0}>↑</button>
                    <button className="small" onClick={() => move(editingPl, i, 1)} disabled={i === editingPl.songIds.length - 1}>↓</button>
                    <button className="small danger" onClick={() => toggleInPlaylist(editingPl, id)}>✕</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Songs */}
        <div className="stack">
          <h3 style={{ fontSize: '1rem' }}>
            {editingPl ? <>Add to “{editingPl.name}” <span className="muted">· tick songs</span></> : <>Songs · {library.songs.length}</>}
          </h3>
          <input type="search" placeholder="Search title or artist…" value={songQuery}
            onChange={(e) => { setSongQuery(e.target.value); setSongLimit(PAGE); }} />
          {editingPl && songQuery.trim() && filteredSongs.length > 0 && (
            <button className="small" onClick={() => setPlaylistSongs(editingPl, [...editingPl.songIds, ...filteredSongs.map((s) => s.id).filter((id) => !editingPl.songIds.includes(id))])}>
              Add all {filteredSongs.length} matches
            </button>
          )}
          {songSource.length === 0 && <p className="muted">No songs uploaded yet.</p>}
          <ul className="list" style={{ maxHeight: 420, overflowY: 'auto' }}>
            {filteredSongs.slice(0, songLimit).map((s) => (
              <li key={s.id}>
                {editingPl && (
                  <input type="checkbox" checked={editingPl.songIds.includes(s.id)} onChange={() => toggleInPlaylist(editingPl, s.id)} />
                )}
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="ellipsis">{s.title}</div>
                  {s.artist && <div className="muted ellipsis">{s.artist}</div>}
                </div>
                {s.global && code !== 'global' && <span className="badge listener">default</span>}
                <span className="muted">{fmt(s.duration)}</span>
                {ownIds.has(s.id) && (
                  <button className="small danger" title="Delete song"
                    onClick={() => confirm(`Delete "${s.title}" for everyone?`) && api('DELETE', `/songs/${s.id}`)}>✕</button>
                )}
              </li>
            ))}
          </ul>
          {filteredSongs.length > songLimit && (
            <button className="small" onClick={() => setSongLimit((l) => l + PAGE)}>
              Show more ({songLimit} of {filteredSongs.length})
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
