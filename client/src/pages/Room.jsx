import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { createClock, expectedPosition, SyncedPlayer } from '../sync.js';
import { startBeat } from '../beat.js';
import { fmt, getAdminToken, getClientId, getName, setName } from '../identity.js';
import { navigate } from '../App.jsx';
import Admin from './Admin.jsx';

const EMPTY = { songs: [], playlists: [] };

export default function Room({ code }) {
  const [name, setNameState] = useState(getName());
  if (!name) return <NameGate onDone={setNameState} />;
  return <RoomInner code={code} name={name} />;
}

function NameGate({ onDone }) {
  const [v, setV] = useState('');
  return (
    <div className="home">
      <form className="card stack" style={{ width: 'min(360px,100%)' }}
        onSubmit={(e) => { e.preventDefault(); if (v.trim()) { setName(v); onDone(v.trim()); } }}>
        <h2>What should we call you?</h2>
        <input autoFocus value={v} maxLength={30} onChange={(e) => setV(e.target.value)} placeholder="Your name" />
        <button className="primary" disabled={!v.trim()}>Join</button>
      </form>
    </div>
  );
}

function RoomInner({ code, name }) {
  const audioRef = useRef(null);
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const socketRef = useRef(null);
  const playerRef = useRef(null);

  const [connected, setConnected] = useState(false);
  const [fatal, setFatal] = useState('');
  const [me, setMe] = useState(null);
  const [state, setState] = useState(null);
  const [roomLib, setRoomLib] = useState(EMPTY);
  const [globalLib, setGlobalLib] = useState(EMPTY);
  const [members, setMembers] = useState([]);
  const [openControl, setOpenControl] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState('');
  const toastTimer = useRef();

  const flash = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3000);
  }, []);

  const loadGlobal = useCallback(() => {
    fetch('/api/library').then((r) => r.json()).then(setGlobalLib).catch(() => {});
  }, []);

  useEffect(() => {
    const socket = io({ transports: ['websocket', 'polling'] });
    const clock = createClock(socket);
    const player = new SyncedPlayer(audioRef.current, clock);
    player.onBlocked = () => setUnlocked(false);
    socketRef.current = socket;
    playerRef.current = player;
    const stopBeat = startBeat(player, wrapRef.current, canvasRef.current);

    const onState = (s) => { setState(s); player.setState(s); };

    // Runs on first connect and after every reconnect.
    socket.on('connect', async () => {
      setConnected(true);
      loadGlobal();
      await clock.sync();
      const res = await socket.emitWithAck('room:join', {
        code, name, clientId: getClientId(), adminToken: getAdminToken(code),
      });
      if (!res.ok) { setFatal(res.error); socket.disconnect(); return; }
      setMe(res.me);
      setRoomLib(res.library);
      setOpenControl(res.openControl);
      onState(res.state);
    });
    socket.on('disconnect', () => setConnected(false));
    socket.on('state', onState);
    socket.on('library', setRoomLib);
    socket.on('globalLibrary', loadGlobal);
    socket.on('members', setMembers);
    socket.on('me', setMe);
    socket.on('openControl', setOpenControl);
    socket.on('kicked', () => setFatal('The admin removed you from this room'));

    const resync = setInterval(() => clock.sync(4), 30000);
    const tick = setInterval(() => setNow(clock.now()), 250);
    return () => {
      clearInterval(resync);
      clearInterval(tick);
      stopBeat();
      player.destroy();
      socket.disconnect();
    };
  }, [code, name, loadGlobal]);

  const songsById = useMemo(() => {
    const m = new Map();
    for (const s of globalLib.songs) m.set(s.id, s);
    for (const s of roomLib.songs) m.set(s.id, s);
    return m;
  }, [roomLib, globalLib]);
  const playlists = useMemo(() => [...roomLib.playlists, ...globalLib.playlists], [roomLib, globalLib]);

  const canControl = me && (me.role === 'admin' || me.role === 'dj' || openControl);
  const isAdmin = me?.role === 'admin';

  const control = async (action, extra = {}) => {
    const res = await socketRef.current.emitWithAck('control', { action, ...extra });
    if (!res.ok) flash(res.error);
  };
  const adminEmit = async (event, payload) => {
    const res = await socketRef.current.emitWithAck(event, payload);
    if (!res.ok) flash(res.error);
  };

  if (fatal) {
    return (
      <div className="home">
        <div className="card stack" style={{ textAlign: 'center' }}>
          <div className="error">{fatal}</div>
          <button onClick={() => navigate('/')}>Back home</button>
        </div>
      </div>
    );
  }

  const song = state?.song;
  const pos = expectedPosition(state, now);
  const currentPl = playlists.find((p) => p.id === state?.playlistId);
  const totalSongs = roomLib.songs.length + globalLib.songs.length;

  return (
    <div className="wrap stack beat" ref={wrapRef}>
      <div className="beat-bg" aria-hidden />
      <audio ref={audioRef} playsInline />

      {!unlocked && me && (
        <div className="overlay">
          <div className="stack" style={{ alignItems: 'center' }}>
            <button className="primary tap-btn" onClick={async () => { await playerRef.current.unlock(); setUnlocked(true); }}>
              Tap to start audio
            </button>
            <span className="muted">Browsers only play sound after you tap once.</span>
          </div>
        </div>
      )}

      <header className="row spread">
        <a className="logo" href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }}
          style={{ color: 'var(--text)', textDecoration: 'none', fontSize: '1.4rem' }}>SyncRoom</a>
        <div className="row">
          <span className="muted">Room</span>
          <button className="room-code" title="Copy code"
            onClick={() => navigator.clipboard?.writeText(code).then(() => flash('Code copied'), () => {})}>
            {code}
          </button>
        </div>
        <div className="row muted" title="Playback drift versus the server">
          <span className={`dot ${connected ? '' : 'off'}`} />
          {connected ? `synced · ${Math.round(Math.abs(playerRef.current?.drift ?? 0) * 1000)}ms` : 'reconnecting…'}
        </div>
      </header>

      {/* Now playing */}
      <section className="card stack now-playing">
        <div className="row spread">
          <div className="grow">
            <div className="muted">{currentPl ? `Playlist · ${currentPl.name}` : 'Now playing'}</div>
            <h1 className="ellipsis" style={{ fontSize: '1.6rem' }}>{song ? song.title : 'Nothing playing'}</h1>
            {song?.artist && <div className="muted ellipsis">{song.artist}</div>}
          </div>
          <div className="row">
            <button className="icon" disabled={!canControl} onClick={() => control('prev')} aria-label="Previous">⏮</button>
            {state?.paused || !song ? (
              <button className="icon big primary play-btn" disabled={!canControl || !totalSongs} onClick={() => control('resume')} aria-label="Play">▶</button>
            ) : (
              <button className="icon big primary play-btn" disabled={!canControl} onClick={() => control('pause')} aria-label="Pause">⏸</button>
            )}
            <button className="icon" disabled={!canControl || !song} onClick={() => control('next')} aria-label="Next">⏭</button>
          </div>
        </div>
        <canvas ref={canvasRef} className="viz" aria-hidden />
        <div className={`progress ${canControl && song ? 'seekable' : ''}`}
          onClick={(e) => {
            if (!canControl || !song) return;
            const r = e.currentTarget.getBoundingClientRect();
            control('seek', { pos: ((e.clientX - r.left) / r.width) * song.duration });
          }}>
          <div style={{ width: song ? `${(pos / song.duration) * 100}%` : 0 }} />
        </div>
        <div className="row spread muted">
          <span>{fmt(pos)}</span>
          {!canControl && <span>Only the admin and DJs can control playback</span>}
          <span>{fmt(song?.duration)}</span>
        </div>
      </section>

      <div className="grid">
        <Library roomLib={roomLib} globalLib={globalLib} playlists={playlists} songsById={songsById}
          state={state} canControl={canControl} control={control} />

        <section className="card">
          <h2>People · {members.length}</h2>
          <ul className="list">
            {members.map((m) => (
              <li key={m.clientId}>
                <span className="grow ellipsis">{m.name}{m.clientId === me?.clientId && <span className="muted"> (you)</span>}</span>
                <span className={`badge ${m.role}`}>{m.role}</span>
                {isAdmin && m.role !== 'admin' && (
                  <>
                    <button className="small" onClick={() => adminEmit('admin:setRole', { clientId: m.clientId, role: m.role === 'dj' ? 'listener' : 'dj' })}>
                      {m.role === 'dj' ? 'Revoke' : 'Make DJ'}
                    </button>
                    <button className="small danger" title="Remove from room" onClick={() => adminEmit('admin:kick', { clientId: m.clientId })}>✕</button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {isAdmin && (
            <label className="row muted" style={{ marginTop: '.75rem' }}>
              <input type="checkbox" checked={openControl} onChange={(e) => adminEmit('admin:openControl', { value: e.target.checked })} />
              Let everyone control playback
            </label>
          )}
        </section>
      </div>

      {isAdmin && (
        <Admin code={code} title="Room admin" library={roomLib}
          pickable={[...roomLib.songs, ...globalLib.songs]} flash={flash}
          note="Songs you upload here only play in this room. Everyone can play the default library." />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

const PAGE = 100;
const matches = (q) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (s) => words.every((w) => s.title.toLowerCase().includes(w) || (s.artist ?? '').toLowerCase().includes(w));
};

function Library({ roomLib, globalLib, playlists, songsById, state, canControl, control }) {
  const [tab, setTab] = useState('queue');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [tab, query]);

  const pl = playlists.find((p) => `pl${p.id}` === tab);
  const currentId = state?.song?.id;

  const { items, playlistId, label } = useMemo(() => {
    if (tab === 'queue') {
      const q = state?.queue ?? [];
      const start = Math.max(0, state?.index ?? 0);
      return { items: [...q.slice(start), ...q.slice(0, start)].map((id) => songsById.get(id)).filter(Boolean), playlistId: state?.playlistId ?? undefined, label: 'Up next' };
    }
    if (tab === 'room') return { items: roomLib.songs, label: 'Room uploads' };
    if (pl) return { items: pl.songIds.map((id) => songsById.get(id)).filter(Boolean), playlistId: pl.id, label: pl.name };
    return { items: [...roomLib.songs, ...globalLib.songs], label: 'All songs' };
  }, [tab, pl, state, songsById, roomLib, globalLib]);

  const filtered = useMemo(() => (query.trim() ? items.filter(matches(query)) : items), [items, query]);
  const shown = filtered.slice(0, limit);

  return (
    <section className="card">
      <input className="search" type="search" placeholder={`Search ${label.toLowerCase()}…`} value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="tabs">
        <button className={`small ${tab === 'queue' ? 'on' : ''}`} onClick={() => setTab('queue')}>Up next</button>
        <button className={`small ${tab === 'all' ? 'on' : ''}`} onClick={() => setTab('all')}>All songs · {roomLib.songs.length + globalLib.songs.length}</button>
        {roomLib.songs.length > 0 && (
          <button className={`small ${tab === 'room' ? 'on' : ''}`} onClick={() => setTab('room')}>Room uploads · {roomLib.songs.length}</button>
        )}
        {playlists.map((p) => (
          <button key={p.id} className={`small ${tab === `pl${p.id}` ? 'on' : ''}`} onClick={() => setTab(`pl${p.id}`)}
            style={{ borderLeft: `4px solid var(--pl-${p.accent})` }} title={p.global ? 'Default playlist' : 'This room’s playlist'}>
            {p.name} · {p.songIds.length}
          </button>
        ))}
      </div>
      {filtered.length === 0 ? (
        <p className="muted">
          {query ? 'No matches.' : tab === 'queue' ? 'Nothing queued. Pick a song or playlist.' : 'No songs here yet.'}
        </p>
      ) : (
        <>
          <ul className="list">
            {shown.map((s, i) => (
              <li key={`${s.id}-${i}`} className={s.id === currentId ? 'current' : ''}>
                {pl && <span className="pl-tag" style={{ background: `var(--pl-${pl.accent})` }} />}
                <span className="muted" style={{ minWidth: '1.8rem', textAlign: 'right' }}>{i + 1}</span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="ellipsis">{s.title}</div>
                  {s.artist && <div className="muted ellipsis">{s.artist}</div>}
                </div>
                <span className="muted">{fmt(s.duration)}</span>
                <button className="small" disabled={!canControl} onClick={() => control('play', { songId: s.id, playlistId })}>
                  {s.id === currentId ? '↻' : '▶'}
                </button>
              </li>
            ))}
          </ul>
          {filtered.length > shown.length && (
            <div className="row spread" style={{ marginTop: '.5rem' }}>
              <span className="muted">Showing {shown.length} of {filtered.length}. Search to narrow down.</span>
              <button className="small" onClick={() => setLimit((l) => l + PAGE)}>Show more</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
