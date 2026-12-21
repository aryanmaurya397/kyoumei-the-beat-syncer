import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { navigate } from '../App.jsx';
import { getAdminToken, setAdminToken } from '../identity.js';
import Admin from './Admin.jsx';
import SongLibrary from '../components/SongLibrary.jsx';
import SettingsButton from '../components/Settings.jsx';
import Scene from '../components/Scene.jsx';

// /library: manage the default songs and playlists that every room can play.
export default function LibraryPage() {
  const [authed, setAuthed] = useState(!!getAdminToken('global'));
  const [lib, setLib] = useState({ songs: [], playlists: [] });
  const [toast, setToast] = useState('');
  const toastTimer = useRef();

  const flash = useCallback((m) => {
    setToast(m);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3500);
  }, []);
  const load = useCallback(() => fetch('/api/library').then((r) => r.json()).then(setLib).catch(() => {}), []);

  useEffect(() => {
    if (!authed) return;
    load();
    // Refresh when the library changes elsewhere (another admin tab, or `npm run import`).
    const s = io({ transports: ['websocket', 'polling'] });
    s.on('globalLibrary', load);
    return () => s.disconnect();
  }, [authed, load]);

  if (!authed) return <Login onDone={() => setAuthed(true)} />;

  const minutes = Math.round(lib.songs.reduce((a, s) => a + s.duration, 0) / 60);

  return (
    <div className="wrap stack">
      <Scene intensity={0.3} />
      <header className="row spread">
        <a className="logo" href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }}
          style={{ color: 'var(--text)', textDecoration: 'none', fontSize: '1.4rem' }}>SyncRoom</a>
        <span className="muted">{lib.songs.length} songs · {lib.playlists.length} playlists · {Math.floor(minutes / 60)}h {minutes % 60}m</span>
        <div className="row">
          <SettingsButton />
          <button className="small ghost" onClick={() => { localStorage.removeItem('syncroom:admin:global'); setAuthed(false); }}>Log out</button>
        </div>
      </header>
      <section className="card stack">
        <h2 style={{ margin: 0 }}>All songs</h2>
        <div className="muted">With the library password you can edit or delete anyone’s songs.</div>
        <SongLibrary songs={lib.songs} flash={flash} />
      </section>
      <Admin code="global" title="Shared playlists" library={lib} pickable={lib.songs} flash={flash} onChange={load}
        note="Every room can play these playlists." />
      <section className="card stack">
        <h2 style={{ margin: 0 }}>Bulk import from a folder</h2>
        <div className="muted">Run this on the computer that hosts SyncRoom. Each subfolder becomes a playlist, re-running skips songs already imported, and rooms pick up the new songs within seconds.</div>
        <code className="cmd">cd ~/syncroom && npm run import -- ~/Music/YourFolder</code>
      </section>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function Login({ onDone }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    const r = await fetch('/api/library/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }),
    }).catch(() => null);
    setBusy(false);
    if (!r?.ok) return setErr('Wrong password');
    setAdminToken('global', pw);
    onDone();
  }
  return (
    <div className="home">
      <form className="card stack" style={{ width: 'min(380px,100%)' }} onSubmit={submit}>
        <h2>Default library</h2>
        <div className="muted">The password is in <code>~/syncroom/data/library-password.txt</code> on the host.</div>
        <input type="password" autoFocus placeholder="Library password" value={pw} onChange={(e) => setPw(e.target.value)} />
        <button className="primary" disabled={!pw || busy}>Open</button>
        {err && <div className="error">{err}</div>}
      </form>
    </div>
  );
}
