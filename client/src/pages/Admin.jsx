import { useRef, useState } from 'react';
import { fmt, getAdminToken } from '../identity.js';

// Admin-only: upload songs, build playlists, delete songs.
export default function Admin({ code, library, flash }) {
  const token = getAdminToken(code);
  const fileRef = useRef(null);
  const [progress, setProgress] = useState(null);
  const [over, setOver] = useState(false);
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState(null); // playlist id being edited

  const api = async (method, path, body) => {
    const res = await fetch(`/api/rooms/${code}${path}`, {
      method,
      headers: { 'x-admin-token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) flash(data.error || 'Request failed');
    return res.ok ? data : null;
  };

  function upload(files) {
    files = [...files];
    if (!files.length) return;
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f));
    // XHR rather than fetch so we can show upload progress.
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/rooms/${code}/songs`);
    xhr.setRequestHeader('x-admin-token', token);
    xhr.upload.onprogress = (e) => e.lengthComputable && setProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      setProgress(null);
      try {
        const r = JSON.parse(xhr.responseText);
        const skipped = files.length - r.added.length;
        if (skipped) flash(`${skipped} file(s) skipped (not audio or unreadable)`);
      } catch {
        flash('Upload failed');
      }
    };
    xhr.onerror = () => { setProgress(null); flash('Upload failed'); };
    xhr.send(fd);
  }

  async function createPlaylist(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    const r = await api('POST', '/playlists', { name: newName });
    if (r) { setNewName(''); setEditing(r.id); }
  }

  const editingPl = library.playlists.find((p) => p.id === editing);
  const toggleInPlaylist = (pl, songId) => {
    const ids = pl.songIds.includes(songId) ? pl.songIds.filter((x) => x !== songId) : [...pl.songIds, songId];
    api('PATCH', `/playlists/${pl.id}`, { songIds: ids });
  };
  const move = (pl, i, d) => {
    const ids = [...pl.songIds];
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    api('PATCH', `/playlists/${pl.id}`, { songIds: ids });
  };
  const songsById = Object.fromEntries(library.songs.map((s) => [s.id, s]));

  return (
    <section className="card stack">
      <div className="row spread">
        <h2 style={{ margin: 0 }}>Admin</h2>
        <span className="badge admin">admin</span>
      </div>

      <div
        className={`dropzone ${over ? 'over' : ''}`}
        onClick={() => fileRef.current.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files); }}
      >
        <input ref={fileRef} type="file" accept="audio/*" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
        {progress === null ? (
          <>
            <strong style={{ color: 'var(--upload)' }}>Upload songs</strong>
            <div className="muted">Drop audio files here or tap to pick (mp3, m4a, ogg, wav, flac)</div>
          </>
        ) : (
          <div>Uploading… {progress}%</div>
        )}
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
        {/* Playlists */}
        <div className="stack">
          <h3 style={{ fontSize: '1rem' }}>Playlists</h3>
          <form className="row" onSubmit={createPlaylist}>
            <input className="grow" placeholder="New playlist name" value={newName} maxLength={60} onChange={(e) => setNewName(e.target.value)} />
            <button disabled={!newName.trim()}>Create</button>
          </form>
          <ul className="list">
            {library.playlists.map((p) => (
              <li key={p.id} className={editing === p.id ? 'current' : ''}>
                <span className="pl-tag" style={{ background: `var(--pl-${p.accent})` }} />
                <span className="grow ellipsis">{p.name} <span className="muted">· {p.songIds.length}</span></span>
                <button className="small" onClick={() => setEditing(editing === p.id ? null : p.id)}>{editing === p.id ? 'Done' : 'Edit'}</button>
                <button className="small danger" onClick={() => confirm(`Delete playlist "${p.name}"?`) && api('DELETE', `/playlists/${p.id}`)}>✕</button>
              </li>
            ))}
          </ul>
          {editingPl && (
            <div className="stack">
              <div className="muted">Order of “{editingPl.name}”</div>
              <ul className="list">
                {editingPl.songIds.map((id, i) => songsById[id] && (
                  <li key={id}>
                    <span className="grow ellipsis">{i + 1}. {songsById[id].title}</span>
                    <button className="small" onClick={() => move(editingPl, i, -1)} disabled={i === 0}>↑</button>
                    <button className="small" onClick={() => move(editingPl, i, 1)} disabled={i === editingPl.songIds.length - 1}>↓</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Songs */}
        <div className="stack">
          <h3 style={{ fontSize: '1rem' }}>
            Songs {editingPl && <span className="muted">· tick to add to “{editingPl.name}”</span>}
          </h3>
          {library.songs.length === 0 && <p className="muted">No songs uploaded yet.</p>}
          <ul className="list" style={{ maxHeight: 360, overflowY: 'auto' }}>
            {library.songs.map((s) => (
              <li key={s.id}>
                {editingPl && (
                  <input type="checkbox" checked={editingPl.songIds.includes(s.id)} onChange={() => toggleInPlaylist(editingPl, s.id)} />
                )}
                <span className="grow ellipsis">{s.title}</span>
                <span className="muted">{fmt(s.duration)}</span>
                <button className="small danger" title="Delete song"
                  onClick={() => confirm(`Delete "${s.title}" for everyone?`) && api('DELETE', `/songs/${s.id}`)}>✕</button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
