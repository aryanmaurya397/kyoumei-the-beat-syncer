import { useEffect, useMemo, useRef, useState } from 'react';
import { setTheme, themeVars } from '../theme.js';
import { useTheme } from './Settings.jsx';

// Before/after hero (video effect #2). Two full layers: Day (light theme colours) on the left,
// Night (dark/black theme colours) on the right, split by a draggable handle. Releasing the
// handle past 70 % / 30 % switches the whole site to that mode.
const DARK_POS = 4, LIGHT_POS = 96;

export default function BeforeAfter({ day, night }) {
  const t = useTheme();
  const nightMode = t.mode === 'black' ? 'black' : 'dark';
  // Recomputed whenever the theme changes (palette, album colours…), so both sides stay real previews.
  const dayVars = useMemo(() => themeVars('light').vars, [t]); // eslint-disable-line react-hooks/exhaustive-deps
  const nightVars = useMemo(() => themeVars(nightMode).vars, [t, nightMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const [pos, setPos] = useState(t.dark ? DARK_POS : LIGHT_POS); // % where Night begins
  const [dragging, setDragging] = useState(false);
  const box = useRef(null);

  // Theme changed elsewhere (settings panel): follow it.
  useEffect(() => { if (!dragging) setPos(t.dark ? DARK_POS : LIGHT_POS); }, [t.dark]); // eslint-disable-line react-hooks/exhaustive-deps

  // First visit: swing the handle once so people see it can be dragged.
  useEffect(() => {
    if (localStorage.getItem('syncroom:baHint') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    localStorage.setItem('syncroom:baHint', '1');
    const home = t.dark ? DARK_POS : LIGHT_POS;
    const a = setTimeout(() => setPos(home === DARK_POS ? 42 : 58), 1200);
    const b = setTimeout(() => setPos(home), 2300);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (p) => {
    if (p > 70) { setTheme({ mode: 'light' }); setPos(LIGHT_POS); }
    else if (p < 30) { setTheme({ mode: nightMode }); setPos(DARK_POS); }
    else setPos(t.dark ? DARK_POS : LIGHT_POS);
  };
  const fromEvent = (e) => {
    const r = box.current.getBoundingClientRect();
    return Math.min(98, Math.max(2, ((e.clientX - r.left) / r.width) * 100));
  };

  return (
    <div className="ba" ref={box}>
      <div className="ba-layer ba-day" style={dayVars}>
        {day}
        <span className="ba-chip ba-chip-day">DAY</span>
      </div>
      <div className={`ba-layer ba-night ${dragging ? '' : 'ba-anim'}`} style={{ ...nightVars, clipPath: `inset(0 0 0 ${pos}%)` }}>
        {night}
        <span className="ba-chip ba-chip-night">NIGHT</span>
      </div>
      <div
        className={`ba-handle ${dragging ? '' : 'ba-anim'}`}
        style={{ left: `${pos}%` }}
        role="slider" tabIndex={0} aria-label="Drag between Day (light) and Night (dark) theme"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pos)}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDragging(true); setPos(fromEvent(e)); }}
        onPointerMove={(e) => dragging && setPos(fromEvent(e))}
        onPointerUp={(e) => { setDragging(false); pick(fromEvent(e)); }}
        onPointerCancel={() => { setDragging(false); pick(pos); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setPos((p) => Math.max(2, p - 6));
          if (e.key === 'ArrowRight') setPos((p) => Math.min(98, p + 6));
          if (e.key === 'Enter' || e.key === ' ') pick(pos);
        }}
      >
        <span className="ba-knob">⇆</span>
        <span className="ba-drag">Drag</span>
      </div>
    </div>
  );
}
