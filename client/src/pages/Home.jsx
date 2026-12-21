import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { navigate } from '../App.jsx';
import { getName, setName, setAdminToken } from '../identity.js';
import SettingsButton from '../components/Settings.jsx';
import Scene from '../components/Scene.jsx';
import BeforeAfter from '../components/BeforeAfter.jsx';
import DitherPlanet from '../components/DitherPlanet.jsx';
import SplitFlap from '../components/SplitFlap.jsx';
import SongLibrary from '../components/SongLibrary.jsx';
import SoloPlayer, { useSolo } from '../components/SoloPlayer.jsx';
import { melt } from '../liquid.js';

// A name needs at least one letter: an all-digit "name" is usually a room code typed in the wrong box.
export const looksLikeName = (n) => /\p{L}/u.test(n);

const WORDS = ['TOGETHER', 'IN SYNC', 'OUT LOUD', 'ANYWHERE', 'AS ONE'];

export default function Home() {
  const [name, setNameState] = useState(() => (looksLikeName(getName()) ? getName() : ''));
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [word, setWord] = useState(0);
  const [boom, setBoom] = useState(0);

  const [songs, setSongs] = useState([]);
  const [toast, setToast] = useState('');
  const toastTimer = useRef();
  const flash = useCallback((m) => {
    setToast(m);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3500);
  }, []);
  const solo = useSolo(flash);

  // The shared library, refreshed whenever anyone adds or edits a song.
  useEffect(() => {
    const load = () => fetch('/api/library').then((r) => r.json()).then((l) => setSongs(l.songs.filter((s) => s.source === 'file'))).catch(() => {});
    const s = io({ transports: ['websocket', 'polling'] });
    s.on('connect', load);
    s.on('globalLibrary', load);
    load();
    return () => s.disconnect();
  }, []);

  // Split-flap headline cycles every 3 s.
  useEffect(() => {
    const id = setInterval(() => setWord((w) => (w + 1) % WORDS.length), 3000);
    return () => clearInterval(id);
  }, []);

  const needName = () => {
    const n = name.trim();
    if (/^\d{6}$/.test(n)) {
      // Room code typed into the name box: move it where it belongs.
      setCode(n);
      setNameState('');
      setError('That’s a room code, so it went to the join box. Now type your name.');
      return true;
    }
    if (!looksLikeName(n)) {
      setError(n ? 'Use a name with letters in it' : 'Enter your name first');
      return true;
    }
    setName(name);
    return false;
  };

  // The planet explodes and the pillars melt, then we land in the room.
  const goTo = (path) => {
    setBoom((b) => b + 1);
    melt();
    setTimeout(() => navigate(path), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 900);
  };

  async function create() {
    if (needName()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/rooms', { method: 'POST' });
      const room = await res.json();
      setAdminToken(room.code, room.adminToken);
      goTo(`/room/${room.code}`);
    } catch {
      setError('Could not reach the server');
      setBusy(false);
    }
  }

  async function join(e) {
    e.preventDefault();
    if (needName()) return;
    if (!/^\d{6}$/.test(code)) return setError('Room codes are 6 digits');
    setBusy(true);
    const res = await fetch(`/api/rooms/${code}`).catch(() => null);
    if (!res?.ok) { setBusy(false); return setError('No room with that code'); }
    goTo(`/room/${code}`);
  }

  return (
    <>
    <div className="hero">
      <BeforeAfter
        day={<>
          <Scene layout="pillars" />
          <DitherPlanet variant="sun" explodeKey={boom} className="hero-orb" />
          <h1 className="hero-head hero-serif">Quiet<br /><em>rooms.</em></h1>
        </>}
        night={<>
          <Scene layout="pillars" />
          <div className="orb-glow" aria-hidden />
          <DitherPlanet variant="planet" explodeKey={boom} className="hero-orb" />
          <h1 className="hero-head hero-bold">LOUD<br />NIGHTS.</h1>
        </>}
      />
      <div className="corner"><SettingsButton /></div>

      <div className="hero-ui">
        <div className="flap-row">
          <span className="flap-label">SyncRoom · we play</span>
          <SplitFlap text={WORDS[word]} length={8} size="lg" />
        </div>
        <div className="card stack">
          <input placeholder="Your name" value={name} maxLength={30} onChange={(e) => setNameState(e.target.value)} />
          <button className="primary" onClick={create} disabled={busy}>Create a room</button>
        </div>
        <form className="card stack" onSubmit={join}>
          <input
            className="code-input"
            inputMode="numeric"
            placeholder="000000"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <button type="submit" disabled={busy || code.length !== 6}>Join room</button>
        </form>
        <a className="card" href="#library" style={{ color: 'var(--text)', textDecoration: 'none' }}>Search and play {songs.length} songs ↓</a>
        {error && <div className="error hero-error">{error}</div>}
      </div>
    </div>
    <main className="wrap home-lib" id="library">
      <section className="card stack">
        <h2 style={{ margin: 0 }}>All songs</h2>
        <SongLibrary songs={songs} currentId={solo.song?.id} flash={flash}
          onPlay={(s, list) => solo.playAt(list, list.indexOf(s))} />
      </section>
    </main>
    <SoloPlayer solo={solo} />
    {toast && <div className="toast">{toast}</div>}
    </>
  );
}
