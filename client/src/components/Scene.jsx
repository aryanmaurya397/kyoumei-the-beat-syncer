import { useEffect, useRef, useState } from 'react';
import { useTheme } from './Settings.jsx';

// Minima's generative wallpaper (~/.config/quickshell/minima/Desktop.qml), as a page background.
// Five shapes; each palette has a layout (pillars, orb, circles, sun, blocks, stripes). Switching
// palette morphs the shapes over 900 ms. They float gently, follow the mouse a little (parallax),
// and inside a room they breathe with the music via --level / --pulse from beat.js.

function useViewport() {
  const [size, setSize] = useState({ W: innerWidth, H: innerHeight });
  useEffect(() => {
    const on = () => setSize({ W: innerWidth, H: innerHeight });
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  return size;
}

// Same geometry as Minima's scene.geo(i), in pixels.
function geo(layout, i, W, H, seed) {
  const rnd = (k) => { const x = Math.sin(seed * 97.13 + k * 13.7) * 43758.5453; return x - Math.floor(x); };
  const narrow = W < 700; // phones: shapes span the whole width instead of the right two thirds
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

export default function Scene({ intensity = 1 }) {
  const t = useTheme();
  const { W, H } = useViewport();
  const ref = useRef(null);
  const layout = t.layout ?? 'pillars';

  // Mouse parallax: write --mx/--my (-1..1); each shape moves by its own depth.
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let raf = 0;
    const on = (e) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        ref.current?.style.setProperty('--mx', ((e.clientX / innerWidth) * 2 - 1).toFixed(3));
        ref.current?.style.setProperty('--my', ((e.clientY / innerHeight) * 2 - 1).toFixed(3));
      });
    };
    addEventListener('pointermove', on);
    return () => { removeEventListener('pointermove', on); cancelAnimationFrame(raf); };
  }, []);

  return (
    <div className="scene" ref={ref} aria-hidden style={{ '--scene-op': intensity }}>
      {[0, 1, 2, 3, 4].map((i) => {
        const g = geo(layout, i, W, H, t.seed ?? 1);
        return (
          <div key={i} className={`shape shape-${i} ${layout}`}
            style={{
              left: g.x, top: g.y, width: g.w, height: g.h, borderRadius: g.r,
              backgroundColor: `var(--pl-${(i + 1) % 5})`,
              '--depth': [14, 26, 10, 32, 18][i],
              '--delay': `${-i * 1.7}s`,
            }} />
        );
      })}
    </div>
  );
}
