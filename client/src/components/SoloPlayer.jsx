import { useCallback, useEffect, useRef, useState } from 'react';
import { coverUrl, fmt } from '../identity.js';

// Plays the library alone on this device (home page, no room, no sync).
export function useSolo(flash) {
  const audio = useRef(null);
  const [st, setSt] = useState({ list: [], index: -1 });
  // play() runs inside the tap itself: phones refuse sound that starts later.
  const playAt = useCallback((list, index) => {
    const s = list[index];
    if (!s) return;
    audio.current.src = `/media/${s.file}`;
    audio.current.play().catch((e) => e.name === 'NotSupportedError' && flash(`Can’t play “${s.title}”`));
    setSt({ list, index });
  }, [flash]);
  return { audio, ...st, song: st.list[st.index], playAt };
}

export default function SoloPlayer({ solo }) {
  const { audio, list, index, song, playAt } = solo;
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const pre = useRef(null);
  const step = (d) => list.length && playAt(list, (index + d + list.length) % list.length);
  const prev = () => (audio.current.currentTime > 3 ? (audio.current.currentTime = 0) : step(-1));
  const toggle = () => (audio.current.paused ? audio.current.play().catch(() => {}) : audio.current.pause());

  // Lock-screen / headset controls.
  useEffect(() => {
    const ms = navigator.mediaSession;
    if (!ms || !song) return;
    const art = coverUrl(song);
    ms.metadata = new MediaMetadata({ title: song.title, artist: song.artist ?? '', artwork: art ? [{ src: art, sizes: '480x480', type: 'image/webp' }] : [] });
    const h = { play: toggle, pause: toggle, nexttrack: () => step(1), previoustrack: prev };
    for (const [k, f] of Object.entries(h)) ms.setActionHandler(k, f);
    return () => { for (const k of Object.keys(h)) ms.setActionHandler(k, null); ms.metadata = null; };
  });

  // Once this song has got going, load the next one so the change is instant.
  const next = list.length > 1 ? list[(index + 1) % list.length] : null;
  useEffect(() => {
    if (!next) return;
    const t = setTimeout(() => { pre.current.src = `/media/${next.file}`; pre.current.load(); }, 10000);
    return () => clearTimeout(t);
  }, [next, index]);

  return (
    <>
      <audio ref={audio} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.target.currentTime)} onEnded={() => step(1)} />
      <audio ref={pre} preload="auto" muted aria-hidden />
      {song && (
        <div className="solo" role="region" aria-label="Player">
          <input type="range" min="0" max={song.duration} step="0.1" value={Math.min(time, song.duration)} aria-label="Position"
            onChange={(e) => { audio.current.currentTime = Number(e.target.value); setTime(Number(e.target.value)); }} />
          <div className="solo-row">
            {coverUrl(song, 'sm') ? <img className="cover-sm" src={coverUrl(song, 'sm')} alt="" /> : <span className="cover-sm" />}
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="ellipsis">{song.title}</div>
              <div className="muted ellipsis">{fmt(time)} / {fmt(song.duration)}{song.artist ? ` · ${song.artist}` : ''}</div>
            </div>
            <button className="icon" onClick={prev} aria-label="Previous">⏮</button>
            <button className="icon primary" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>{playing ? '⏸' : '▶'}</button>
            <button className="icon" onClick={() => step(1)} aria-label="Next">⏭</button>
          </div>
        </div>
      )}
    </>
  );
}
