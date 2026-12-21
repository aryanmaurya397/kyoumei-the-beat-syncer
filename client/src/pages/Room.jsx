import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { createClock, expectedPosition, SyncedPlayer } from '../sync.js';
import { YouTubePlayer } from '../ytPlayer.js';
import { startBeat } from '../beat.js';
import { setAlbumImage } from '../theme.js';
import { coverUrl, fmt, getAdminToken, getClientId, getName, matches, setName } from '../identity.js';
import SongLibrary from '../components/SongLibrary.jsx';
import YouTubeSearch from '../components/YouTubeSearch.jsx';
import { navigate } from '../App.jsx';
import Admin from './Admin.jsx';
import SettingsButton, { useTheme } from '../components/Settings.jsx';
import Scene from '../components/Scene.jsx';
import SplitFlap from '../components/SplitFlap.jsx';
import DitherPlanet from '../components/DitherPlanet.jsx';
import { looksLikeName } from './Home.jsx';

const EMPTY = { songs: [], playlists: [] };

function useWide(px = 700) {
  const [wide, setWide] = useState(() => matchMedia(`(min-width: ${px}px)`).matches);
  useEffect(() => {
    const m = matchMedia(`(min-width: ${px}px)`);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [px]);
  return wide;
}

export default function Room({ code }) {
  const [name, setNameState] = useState(() => (looksLikeName(getName()) ? getName() : ''));
  if (!name) return <NameGate onDone={setNameState} />;
  return <RoomInner code={code} name={name} />;
}

function NameGate({ onDone }) {
  const [v, setV] = useState('');
  return (
    <div className="home">
      <form className="card stack" style={{ width: 'min(360px,100%)' }}
        onSubmit={(e) => { e.preventDefault(); if (looksLikeName(v)) { setName(v); onDone(v.trim()); } }}>
        <h2>What should we call you?</h2>
        <input autoFocus value={v} maxLength={30} onChange={(e) => setV(e.target.value)} placeholder="Your name" />
        {v.trim() && !looksLikeName(v) && <div className="muted name-hint">Use a name with letters in it</div>}
        <button className="primary" disabled={!looksLikeName(v)}>Join</button>
      </form>
    </div>
  );
}

function RoomInner({ code, name }) {
  const audioRef = useRef(null);
  const wrapRef = useRef(null);
  const barsRef = useRef(null);
  const ringRef = useRef(null);
  const ytHostRef = useRef(null);
  const socketRef = useRef(null);
  const playerRef = useRef(null);
  const ytRef = useRef(null);
  const stateRef = useRef(null);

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
  const [adTip, setAdTip] = useState(() => !localStorage.getItem('syncroom:adTipSeen'));
  const toastTimer = useRef();
  const theme = useTheme();
  const wide = useWide();

  const flash = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3500);
  }, []);

  const loadGlobal = useCallback(() => {
    fetch('/api/library').then((r) => r.json()).then(setGlobalLib).catch(() => {});
  }, []);

  useEffect(() => {
    const socket = io({ transports: ['websocket', 'polling'] });
    const clock = createClock(socket);
    const player = new SyncedPlayer(audioRef.current, clock);
    const yt = new YouTubePlayer(ytHostRef.current, clock, {
      onDuration: (songId, duration) => socket.emit('song:duration', { songId, duration }),
      onUnplayable: (songId) => socket.emit('song:unplayable', { songId }),
      onReady: (songId) => socket.emit('song:ready', { songId }),
    });
    player.onReady = (songId) => socket.emit('song:ready', { songId });
    player.onBlocked = () => setUnlocked(false);
    socketRef.current = socket;
    playerRef.current = player;
    ytRef.current = yt;
    const stopBeat = startBeat({ player, yt, target: wrapRef.current, barsRef, ringRef });
    window.__syncroom = { player, yt, clock }; // handy for debugging sync from the console

    // Each song plays through exactly one engine: <audio> for files, the iframe for YouTube.
    const onState = (s) => {
      stateRef.current = s;
      setState(s);
      const isYt = s?.song?.source === 'youtube';
      player.setState(isYt ? { ...s, song: null } : s);
      yt.setState(isYt ? s : null);
    };

    socket.on('connect', async () => {
      setConnected(true);
      loadGlobal();
      await clock.sync();
      const res = await socket.emitWithAck('room:join', {
        code, name, clientId: getClientId(), adminToken: getAdminToken(code),
      });
      if (!res.ok) { setFatal(res.error); socket.disconnect(); return; }
      setMe(res.me);
      if (player.unlocked) socket.emit('player:active'); // reconnect after tapping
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
    socket.on('notice', flash);
    socket.on('kicked', () => setFatal('The admin removed you from this room'));

    const resync = setInterval(() => clock.sync(4), 30000);
    const tick = setInterval(() => setNow(clock.now()), 250);
    return () => {
      clearInterval(resync);
      clearInterval(tick);
      stopBeat();
      player.destroy();
      yt.destroy();
      socket.disconnect();
      setAlbumImage(null);
    };
  }, [code, name, loadGlobal, flash]);

  const song = state?.song;
  const cover = coverUrl(song);
  // Frequency data for the dither planet (same analyser beat.js reads).
  const levelsBuf = useRef(new Uint8Array(512));
  const getLevels = useCallback(() => {
    const p = playerRef.current, an = p?.analyser;
    if (!an || p.audio.paused) return null;
    an.getByteFrequencyData(levelsBuf.current);
    return levelsBuf.current;
  }, []);
  useEffect(() => { setAlbumImage(cover); }, [cover]);

  // Warm the cache with the next song so the switch is instant, even on a slow phone.
  const preloadRef = useRef(null);
  const nextId = state?.queue?.length > 1 ? state.queue[(state.index + 1) % state.queue.length] : null;
  const nextSong = nextId != null ? (roomLib.songs.find((x) => x.id === nextId) ?? globalLib.songs.find((x) => x.id === nextId)) : null;
  const nextSrc = nextSong?.source === 'file' ? `/media/${nextSong.file}` : '';
  // Only once the current song has played ~10 s, so it never steals bandwidth from the start.
  const startedAt = state?.startedAt;
  useEffect(() => {
    const el = preloadRef.current;
    if (!el || !nextSrc || el.src.endsWith(nextSrc)) return;
    const t = setTimeout(() => { el.src = nextSrc; el.load(); }, Math.max(0, (startedAt ?? 0) + 10000 - Date.now()));
    return () => clearTimeout(t);
  }, [nextSrc, startedAt]);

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
    return res.ok;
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

  const isYt = song?.source === 'youtube';
  const pos = expectedPosition(state, now);
  const currentPl = playlists.find((p) => p.id === state?.playlistId);
  const totalSongs = roomLib.songs.length + globalLib.songs.length;
  const viz = theme.settings.viz === 'auto' ? (wide ? 'dither' : 'bars') : theme.settings.viz;
  const drift = isYt ? ytRef.current?.drift : playerRef.current?.drift ?? 0;

  return (
    <div className="wrap stack beat" ref={wrapRef}>
      <Scene intensity={0.45} />
      <div className="beat-bg" aria-hidden />
      <audio ref={audioRef} playsInline />
      <audio ref={preloadRef} preload="auto" muted aria-hidden />

      {!unlocked && me && (
        <div className="overlay">
          <div className="stack" style={{ alignItems: 'center' }}>
            <button className="primary tap-btn" onClick={async () => {
              ytRef.current.unlock(); // synchronously inside the tap (mobile autoplay rules)
              socketRef.current.emit('player:active');
              await playerRef.current.unlock();
              setUnlocked(true);
            }}>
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
            <SplitFlap text={code} size="md" label={`Room code ${code}`} />
          </button>
        </div>
        <div className="row">
          <span className="row muted" title="Playback drift versus the server">
            <span className={`dot ${connected ? '' : 'off'}`} />
            {!connected ? 'reconnecting…' : drift == null ? (song && !state?.paused ? 'loading…' : 'synced') : `synced · ${Math.round(Math.abs(drift) * 1000)}ms`}
          </span>
          <SettingsButton />
        </div>
      </header>

      {/* Now playing */}
      <section className="card stack now-playing">
        <div className="np-bg" aria-hidden style={{ backgroundImage: cover ? `url(${cover})` : 'none' }} />
        <div className="np-main">
          <div className="yt-wrap" hidden={!isYt}>
            <div className="yt-box"><div ref={ytHostRef} /></div>
            {isYt && adTip && (
              <div className="ad-tip muted row spread">
                <span>No ads: open this room in Brave, or use uBlock Origin.</span>
                <button className="small ghost" onClick={() => { localStorage.setItem('syncroom:adTipSeen', '1'); setAdTip(false); }}>OK</button>
              </div>
            )}
          </div>
          {!isYt && viz === 'dither' && (
            <div className="planet-wrap">
              <DitherPlanet cover={cover} getLevels={getLevels} explodeKey={song?.id ?? 0} />
            </div>
          )}
          {!isYt && viz === 'circle' && (
            <div className="disc-wrap">
              <canvas ref={ringRef} aria-hidden />
              <div className={`disc ${cover ? '' : 'disc-placeholder'} ${song && !state.paused ? 'spinning' : ''}`}
                style={cover ? { backgroundImage: `url(${cover})` } : undefined} />
            </div>
          )}
          <div className="np-info">
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              {!isYt && viz === 'bars' && cover && <img className="cover-sm" src={cover} alt="" style={{ width: 56, height: 56 }} />}
              <div className="grow">
                <div className="muted">{currentPl ? `Playlist · ${currentPl.name}` : isYt ? 'YouTube' : 'Now playing'}</div>
                {song && [...song.title].length <= 14 ? (
                  // short titles flip in on an airport board when the song changes
                  <h1 className="np-title-flap"><SplitFlap text={song.title} size="sm" /></h1>
                ) : (
                  <h1 className="ellipsis" style={{ fontSize: '1.6rem' }}>{song ? song.title : 'Nothing playing'}</h1>
                )}
                {song?.artist && <div className="muted ellipsis">{song.artist}</div>}
              </div>
            </div>
            <div className="row">
              <button className="icon" disabled={!canControl} onClick={() => control('prev')} aria-label="Previous">⏮</button>
              {state?.paused || !song ? (
                <button className="icon big primary play-btn" disabled={!canControl || (!totalSongs && !song)} onClick={() => control('resume')} aria-label="Play">▶</button>
              ) : (
                <button className="icon big primary play-btn" disabled={!canControl} onClick={() => control('pause')} aria-label="Pause">⏸</button>
              )}
              <button className="icon" disabled={!canControl || !song} onClick={() => control('next')} aria-label="Next">⏭</button>
            </div>
          </div>
        </div>
        {(viz === 'bars' || isYt) && <canvas ref={barsRef} className="viz" aria-hidden />}
        <div className={`progress ${canControl && song?.duration ? 'seekable' : ''}`}
          onClick={(e) => {
            if (!canControl || !song?.duration) return;
            const r = e.currentTarget.getBoundingClientRect();
            control('seek', { pos: ((e.clientX - r.left) / r.width) * song.duration });
          }}>
          <div style={{ width: song?.duration ? `${(pos / song.duration) * 100}%` : 0 }} />
        </div>
        <div className="row spread muted">
          <span>{fmt(pos)}</span>
          {!canControl && <span>Only the admin and DJs can control playback</span>}
          <span>{song?.duration ? fmt(song.duration) : song ? '…' : '0:00'}</span>
        </div>
      </section>

      <div className="grid">
        <Library roomLib={roomLib} globalLib={globalLib} playlists={playlists} songsById={songsById}
          state={state} canControl={canControl} control={control} flash={flash} />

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
          note="Playlists and YouTube links here belong to this room. Upload songs from the All songs tab." />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

const PAGE = 100;

function SongRow({ s, i, current, accent, canControl, onPlay, onQueue }) {
  const cover = coverUrl(s, 'sm');
  return (
    <li className={current ? 'current' : ''}>
      {accent && <span className="pl-tag" style={{ background: `var(--pl-${accent})` }} />}
      <span className="muted" style={{ minWidth: '1.8rem', textAlign: 'right' }}>{i + 1}</span>
      {cover ? <img className="cover-sm" src={cover} alt="" loading="lazy" /> : <span className="cover-sm" />}
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="ellipsis">{s.title}</div>
        <div className="muted ellipsis">{s.source === 'youtube' ? '▶ YouTube · ' : ''}{s.artist ?? ''}</div>
      </div>
      <span className="muted">{s.duration ? fmt(s.duration) : '…'}</span>
      {onQueue && <button className="small" disabled={!canControl} title="Add to Up next" onClick={onQueue}>+</button>}
      <button className="small" disabled={!canControl} onClick={onPlay}>{current ? '↻' : '▶'}</button>
    </li>
  );
}

function Library({ roomLib, globalLib, playlists, songsById, state, canControl, control, flash }) {
  const [tab, setTab] = useState('all');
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
    if (tab === 'room') return { items: roomLib.songs, label: 'Room songs' };
    if (pl) return { items: pl.songIds.map((id) => songsById.get(id)).filter(Boolean), playlistId: pl.id, label: pl.name };
    return { items: [...roomLib.songs, ...globalLib.songs], label: 'All songs' };
  }, [tab, pl, state, songsById, roomLib, globalLib]);

  const filtered = useMemo(() => (query.trim() ? items.filter(matches(query)) : items), [items, query]);
  const shown = filtered.slice(0, limit);

  return (
    <section className="card">
      <div className="tabs">
        <button className={`small ${tab === 'all' ? 'on' : ''}`} onClick={() => setTab('all')}>All songs · {roomLib.songs.length + globalLib.songs.length}</button>
        <button className={`small ${tab === 'queue' ? 'on' : ''}`} onClick={() => setTab('queue')}>Up next</button>
        <button className={`small ${tab === 'yt' ? 'on' : ''}`} onClick={() => setTab('yt')}>YouTube link</button>
        {roomLib.songs.length > 0 && (
          <button className={`small ${tab === 'room' ? 'on' : ''}`} onClick={() => setTab('room')}>Room songs · {roomLib.songs.length}</button>
        )}
        {playlists.map((p) => (
          <button key={p.id} className={`small ${tab === `pl${p.id}` ? 'on' : ''}`} onClick={() => setTab(`pl${p.id}`)}
            style={{ borderLeft: `4px solid var(--pl-${p.accent})` }} title={p.global ? 'Default playlist' : 'This room’s playlist'}>
            {p.name} · {p.songIds.length}
          </button>
        ))}
      </div>

      {tab === 'yt' ? (
        <YouTubeSearch canControl={canControl} control={control} flash={flash} />
      ) : tab === 'all' ? (
        <SongLibrary songs={items} currentId={currentId} canPlay={!!canControl} flash={flash}
          onPlay={(s) => control('play', { songId: s.id })}
          onQueue={(s) => control('enqueue', { songId: s.id }).then((ok) => ok && flash(`Up next: ${s.title}`))} />
      ) : (
        <>
          <input className="search" type="search" placeholder={`Search ${label.toLowerCase()}…`} value={query} onChange={(e) => setQuery(e.target.value)} />
          {filtered.length === 0 ? (
            <p className="muted">
              {query ? 'No matches.' : tab === 'queue' ? 'Nothing queued. Pick a song, or a playlist.' : 'No songs here yet.'}
            </p>
          ) : (
            <>
              <ul className="list">
                {shown.map((s, i) => (
                  <SongRow key={`${s.id}-${i}`} s={s} i={i} current={s.id === currentId} accent={pl?.accent} canControl={canControl}
                    onPlay={() => control('play', { songId: s.id, playlistId })}
                    onQueue={tab !== 'queue' ? () => control('enqueue', { songId: s.id }).then((ok) => ok && flash(`Up next: ${s.title}`)) : undefined} />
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
        </>
      )}
    </section>
  );
}
