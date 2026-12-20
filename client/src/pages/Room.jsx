import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { createClock, expectedPosition, SyncedPlayer } from '../sync.js';
import { fmt, getAdminToken, getClientId, getName, setName } from '../identity.js';
import { navigate } from '../App.jsx';
import Admin from './Admin.jsx';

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
  const socketRef = useRef(null);
  const clockRef = useRef(null);
  const playerRef = useRef(null);

  const [connected, setConnected] = useState(false);
  const [fatal, setFatal] = useState('');
  const [me, setMe] = useState(null);
  const [state, setState] = useState(null);
  const [library, setLibrary] = useState({ songs: [], playlists: [] });
  const [members, setMembers] = useState([]);
  const [openControl, setOpenControl] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState('');

  const flash = useCallback((msg) => {
    setToast(msg);
    clearTimeout(flash.t);
    flash.t = setTimeout(() => setToast(''), 3000);
  }, []);

  useEffect(() => {
    const socket = io({ transports: ['websocket', 'polling'] });
    const clock = createClock(socket);
    const player = new SyncedPlayer(audioRef.current, clock);
    player.onBlocked = () => setUnlocked(false);
    socketRef.current = socket;
    clockRef.current = clock;
    playerRef.current = player;

    const onState = (s) => { setState(s); player.setState(s); };

    // Runs on first connect and after every reconnect.
    socket.on('connect', async () => {
      setConnected(true);
      await clock.sync();
      const res = await socket.emitWithAck('room:join', {
        code, name, clientId: getClientId(), adminToken: getAdminToken(code),
      });
      if (!res.ok) { setFatal(res.error); socket.disconnect(); return; }
      setMe(res.me);
      setLibrary(res.library);
      setOpenControl(res.openControl);
      onState(res.state);
    });
    socket.on('disconnect', () => setConnected(false));
    socket.on('state', onState);
    socket.on('library', setLibrary);
    socket.on('members', setMembers);
    socket.on('me', setMe);
    socket.on('openControl', setOpenControl);
    socket.on('kicked', () => setFatal('The admin removed you from this room'));

    const resync = setInterval(() => clock.sync(4), 30000);
    const tick = setInterval(() => setNow(clock.now()), 250);
    return () => {
      clearInterval(resync);
      clearInterval(tick);
      player.destroy();
      socket.disconnect();
    };
  }, [code, name]);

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
  const playlistById = Object.fromEntries(library.playlists.map((p) => [p.id, p]));
  const queueSongs = (state?.queue ?? []).map((id) => library.songs.find((s) => s.id === id)).filter(Boolean);

  return (
    <div className="wrap stack">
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
        <div className="row muted" title="Clock offset and playback drift versus the server">
          <span className={`dot ${connected ? '' : 'off'}`} />
          {connected
            ? `synced · ${Math.round(Math.abs(playerRef.current?.drift ?? 0) * 1000)}ms`
            : 'reconnecting…'}
        </div>
      </header>

      {/* Now playing */}
      <section className="card stack">
        <div className="row spread">
          <div className="grow">
            <div className="muted">
              {state?.playlistId && playlistById[state.playlistId] ? `Playlist · ${playlistById[state.playlistId].name}` : 'Now playing'}
            </div>
            <h1 className="ellipsis" style={{ fontSize: '1.6rem' }}>{song ? song.title : 'Nothing playing'}</h1>
            {song?.artist && <div className="muted">{song.artist}</div>}
          </div>
          <div className="row">
            <button className="icon" disabled={!canControl} onClick={() => control('prev')} aria-label="Previous">⏮</button>
            {state?.paused || !song ? (
              <button className="icon big primary" disabled={!canControl || !library.songs.length} onClick={() => control('resume')} aria-label="Play">▶</button>
            ) : (
              <button className="icon big primary" disabled={!canControl} onClick={() => control('pause')} aria-label="Pause">⏸</button>
            )}
            <button className="icon" disabled={!canControl || !song} onClick={() => control('next')} aria-label="Next">⏭</button>
          </div>
        </div>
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
        <Library library={library} state={state} queueSongs={queueSongs} canControl={canControl} control={control} />

        {/* Members */}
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

      {isAdmin && <Admin code={code} library={library} flash={flash} />}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function Library({ library, state, queueSongs, canControl, control }) {
  const [tab, setTab] = useState('queue');
  const pl = library.playlists.find((p) => `pl${p.id}` === tab);
  const songsById = Object.fromEntries(library.songs.map((s) => [s.id, s]));

  let items, playlistId;
  if (tab === 'queue') items = queueSongs;
  else if (tab === 'all') items = library.songs;
  else if (pl) { items = pl.songIds.map((id) => songsById[id]).filter(Boolean); playlistId = pl.id; }
  else items = [];

  const currentId = state?.song?.id;
  // When the queue tab is picked, replaying a song keeps the queue's playlist.
  const playFrom = tab === 'queue' ? state?.playlistId ?? undefined : playlistId;

  return (
    <section className="card">
      <div className="tabs">
        <button className={`small ${tab === 'queue' ? 'on' : ''}`} onClick={() => setTab('queue')}>Up next</button>
        <button className={`small ${tab === 'all' ? 'on' : ''}`} onClick={() => setTab('all')}>All songs · {library.songs.length}</button>
        {library.playlists.map((p) => (
          <button key={p.id} className={`small ${tab === `pl${p.id}` ? 'on' : ''}`} onClick={() => setTab(`pl${p.id}`)}
            style={{ borderLeft: `4px solid var(--pl-${p.accent})` }}>
            {p.name} · {p.songIds.length}
          </button>
        ))}
      </div>
      {items.length === 0 ? (
        <p className="muted">{tab === 'queue' ? 'Nothing queued. Pick a song or playlist.' : 'No songs here yet.'}</p>
      ) : (
        <ul className="list">
          {items.map((s, i) => (
            <li key={s.id} className={s.id === currentId ? 'current' : ''}>
              {pl && <span className="pl-tag" style={{ background: `var(--pl-${pl.accent})` }} />}
              <span className="muted" style={{ width: '1.5rem', textAlign: 'right' }}>{i + 1}</span>
              <div className="grow">
                <div className="ellipsis">{s.title}</div>
                {s.artist && <div className="muted ellipsis">{s.artist}</div>}
              </div>
              <span className="muted">{fmt(s.duration)}</span>
              <button className="small" disabled={!canControl} onClick={() => control('play', { songId: s.id, playlistId: playFrom })}>
                {s.id === currentId ? '↻' : '▶'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
