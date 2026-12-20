import { useEffect, useRef } from 'react';
import { useTheme } from './Settings.jsx';
import { createLiquid } from '../liquid.js';

// Minima's generative shapes (~/.config/quickshell/minima/Desktop.qml) as liquid pillars.
// Colours come from the --pl-* variables *where the canvas sits*, so the same scene can be shown
// in Day colours on one side of the before/after divider and Night colours on the other.

// Same geometry as Minima's scene.geo(i), in pixels.
export function geo(layout, i, W, H, seed) {
  const rnd = (k) => { const x = Math.sin(seed * 97.13 + k * 13.7) * 43758.5453; return x - Math.floor(x); };
  const narrow = W < 700; // phones: shapes span the whole width
  const x0 = narrow ? 0.02 : 0.36, step = narrow ? 0.2 : 0.127, pw = narrow ? 0.17 : 0.115;
  const hide = { x: W * (x0 + i * step), y: H + 40, w: W * pw, h: 0, r: (W * pw) / 2 };
  switch (layout) {
    case 'pillars':
    case 'orb': {
      const w = W * pw, h = H * (0.28 + 0.48 * rnd(i));
      if (layout === 'orb' && i === 3) {
        const d = Math.min(W, H) * 0.36;
        return { x: W * (narrow ? 0.55 : 0.12), y: H * 0.14, w: d, h: d, r: d / 2 };
      }
      return { x: W * (x0 + i * step), y: H - h, w, h: h + w, r: w / 2 };
    }
    case 'circles': {
      const d = Math.min(H, W * 1.2) * [0.16, 0.21, 0.53, 0.21, 0.16][i];
      const cx = W * [0.2, 0.32, 0.52, 0.71, 0.82][i];
      return { x: cx - d / 2, y: H * 0.52 - d / 2, w: d, h: d, r: d / 2 };
    }
    case 'sun': {
      if (i !== 0) return hide;
      const d = Math.max(H, W * 0.6) * 1.15;
      return { x: -d * 0.05, y: -d * 0.5, w: d, h: d, r: d / 2 };
    }
    case 'blocks': {
      const xs = narrow ? [0.02, 0.22, 0.42, 0.62, 0.82] : [0.43, 0.5, 0.57, 0.63, 0.83];
      const top = H * ([0.03, 0.07, 0.19, 0.12, 0.45][i] + 0.1 * rnd(i));
      return { x: W * xs[i], y: top, w: W * (narrow ? 0.16 : i === 4 ? 0.085 : 0.075), h: H - top + 20, r: 10 };
    }
    case 'stripes': {
      const sx = W * (narrow ? 0 : 0.45), T = W - sx, base = [0.24, 0.18, 0.2, 0.19, 0.19];
      let x = sx;
      for (let j = 0; j < i; j++) x += base[j] * T;
      return { x, y: 0, w: base[i] * T + 1, h: H, r: 0 };
    }
    default:
      return hide;
  }
}

export default function Scene({ intensity = 1, layout: forced, className = '' }) {
  const t = useTheme();
  const ref = useRef(null);
  const eng = useRef(null);
  const layout = forced ?? t.layout ?? 'pillars';
  const seed = t.seed ?? 1;

  useEffect(() => {
    const c = ref.current;
    eng.current = createLiquid(c, {
      geo: (i, W, H) => geo(layout, i, W, H, seed),
      colors: () => { const cs = getComputedStyle(c); return [1, 2, 3, 4, 0].map((i) => cs.getPropertyValue(`--pl-${i}`).trim()); },
      beatEl: c.closest('.beat'),
    });
    return () => eng.current.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { eng.current?.setGeo((i, W, H) => geo(layout, i, W, H, seed)); }, [layout, seed]);

  return <canvas ref={ref} className={`scene ${className}`} aria-hidden style={{ opacity: intensity }} />;
}
