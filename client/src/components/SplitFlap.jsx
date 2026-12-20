import { useEffect, useRef, useState } from 'react';

// Split-flap board (video effect #9). One tile per character; when the text changes every tile
// rattles through a few random characters (staggered left to right) before landing on its letter,
// like an airport departures board. Each landing/flip re-keys the glyph so CSS plays the flip.
const CHARSET = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const rand = () => CHARSET[1 + Math.floor(Math.random() * (CHARSET.length - 1))];

export default function SplitFlap({ text, length, size = 'md', className = '', label }) {
  const len = Math.max(length ?? 0, [...text].length);
  const target = [...text.toUpperCase()];
  while (target.length < len) target.push(' ');
  const key = target.join('');

  const [tiles, setTiles] = useState(() => target.map(() => ({ ch: ' ', n: 0 })));
  const timers = useRef([]);

  useEffect(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTiles((prev) => target.map((_, i) => prev[i] ?? { ch: ' ', n: 0 }));
    target.forEach((final, i) => {
      const flips = reduce ? 0 : 3 + Math.floor(Math.random() * 5);
      for (let f = 0; f <= flips; f++) {
        const ch = f === flips ? final : rand();
        timers.current.push(setTimeout(() => {
          setTiles((prev) => {
            const next = prev.slice();
            const cur = next[i] ?? { ch: ' ', n: 0 };
            if (cur.ch === ch && f === flips) return prev;
            next[i] = { ch, n: cur.n + 1 };
            return next;
          });
        }, i * 45 + f * 70));
      }
    });
    return () => timers.current.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <span className={`flap-board flap-${size} ${className}`} role="text" aria-label={label ?? text}>
      {tiles.slice(0, len).map((t, i) => (
        <span className={`flap ${t.ch === ' ' ? 'blank' : ''}`} key={i} aria-hidden>
          <span className="flap-ch" key={t.n}>{t.ch === ' ' ? '\u00a0' : t.ch}</span>
        </span>
      ))}
    </span>
  );
}
