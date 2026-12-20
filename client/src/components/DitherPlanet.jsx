import { useEffect, useRef } from 'react';

// Dither planet (video effect #5 "Dither explosion").
// A rotating sphere + tilted ring made only of halftone dots (dot size = light), over a faint dot
// grid. explodeKey changing => every dot shoots outward as a warp-speed streak, then the planet
// re-forms. variant "sun" = warm, ringless, denser (the Day side of the hero).
// cover     => the album art is halftoned onto the sphere in colour, rotating.
// getLevels => () => Uint8Array of analyser bins: bass swells the planet, the ring dances per band.
//
// Speed: only cells inside the sphere/ring are visited, the static grid is pre-rendered once,
// and dots are filled in a few batched paths (one per colour) instead of one fill per dot.

const TAU = Math.PI * 2;
const L = (() => { const v = [-0.45, -0.55, 0.7]; const n = Math.hypot(...v); return v.map((x) => x / n); })();
// Computed colours come back as "rgb(r, g, b)" (registered @property) or "#rrggbb".
const toRGB = (str) => {
  if (str.startsWith('#')) return [1, 3, 5].map((i) => parseInt(str.slice(i, i + 2), 16));
  const m = str.match(/[\d.]+/g);
  return m ? m.slice(0, 3).map(Number) : [240, 240, 230];
};
const lumOf = (str) => { const [r, g, b] = toRGB(str); return (0.3 * r + 0.59 * g + 0.11 * b) / 255; };

export default function DitherPlanet({ variant = 'planet', cover = null, getLevels, explodeKey = 0, className = '' }) {
  const ref = useRef(null);
  const props = useRef({});
  props.current = { variant, cover, getLevels };
  const explodeRef = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    const grid = document.createElement('canvas'); // pre-rendered faint dot grid
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0, H = 0, dpr = 1, raf = 0, gridKey = '';
    let colors = { dot: '#f3f3e6', dotRGB: [243, 243, 230], warm: '#ff5a14', ring: '#5BC0DE', darkBg: true }, colorsAt = 0;
    let tex = null, texUrl = null;
    let boom = null;

    const resize = () => {
      dpr = Math.min(2, devicePixelRatio || 1);
      W = canvas.clientWidth; H = canvas.clientHeight;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      gridKey = '';
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    function loadCover(url) {
      texUrl = url;
      tex = null;
      if (!url) return;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (texUrl !== url) return;
        const n = 64, c = document.createElement('canvas');
        c.width = c.height = n;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, n, n);
        try { tex = { data: g.getImageData(0, 0, n, n).data, n }; } catch { tex = null; }
      };
      img.src = url;
    }

    const geom = (grow = 1, bass = 0) => {
      const sun = props.current.variant === 'sun';
      const S = Math.min(W, H);
      const R = S * (sun ? 0.34 : 0.27) * (1 + bass * 0.09) * grow;
      return { sun, R, cx: W / 2, cy: H / 2, g: Math.max(4.4, R / (sun ? 19 : 23)), a: R * 1.75, b: R * 0.42 };
    };

    function renderGrid() {
      const key = `${W}x${H}:${colors.dot}:${props.current.variant}`;
      if (key === gridKey) return;
      gridKey = key;
      grid.width = canvas.width; grid.height = canvas.height;
      const g2 = grid.getContext('2d');
      g2.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (props.current.variant === 'sun') return; // the sun has no grid
      const { cx, cy, g } = geom();
      const S = Math.min(W, H);
      g2.fillStyle = colors.dot;
      for (let y = g / 2; y < H; y += g) {
        for (let x = g / 2; x < W; x += g) {
          const fade = Math.max(0, 1 - Math.hypot(x - cx, y - cy) / (S * 0.75));
          if (fade < 0.05) continue;
          g2.globalAlpha = 0.18 + 0.3 * fade;
          const r = 0.45 + g * 0.06 * fade;
          g2.fillRect(x - r, y - r, r * 2, r * 2);
        }
      }
    }

    // Collect this frame's dots, bucketed by colour: Map<color, [x, y, r, ...]>
    function planetDots(t, alpha = 1, grow = 1) {
      const lv = props.current.getLevels?.();
      const bass = lv ? (lv[1] + lv[2] + lv[3] + lv[4]) / 4 / 255 : 0;
      const band = (k) => (lv ? lv[Math.min(lv.length - 1, 2 + Math.floor(Math.pow(k, 1.6) * 180))] / 255 : 0);
      const { sun, R, cx, cy, g, a, b } = geom(grow, bass);
      const tilt = -0.32, ct = Math.cos(tilt), st = Math.sin(tilt);
      const rot = t * (sun ? 0.05 : 0.16);
      const buckets = new Map();
      const put = (col, x, y, r) => {
        if (r < 0.3) return;
        let arr = buckets.get(col);
        if (!arr) buckets.set(col, (arr = []));
        arr.push(x, y, r);
      };
      // only the box that can contain sphere or ring
      const hx = sun ? R : a, hy = sun ? R : Math.max(R, a * Math.abs(st) + b);
      const x0 = cx - hx, y0 = cy - hy;
      const startX = x0 - ((x0 - g / 2) % g), startY = y0 - ((y0 - g / 2) % g);
      for (let y = startY; y <= cy + hy; y += g) {
        for (let x = startX; x <= cx + hx; x += g) {
          const dx = (x - cx) / R, dy = (y - cy) / R, d2 = dx * dx + dy * dy;
          let inRing = false, front = false, ang = 0;
          if (!sun) {
            const rx = (x - cx) * ct + (y - cy) * st, ry = -(x - cx) * st + (y - cy) * ct;
            const e = (rx / a) ** 2 + (ry / b) ** 2;
            inRing = e > 0.7 && e < 1;
            front = ry > 0;
            if (inRing) ang = Math.atan2(ry / b, rx / a);
          }
          if (d2 < 1 && !(inRing && front)) {
            const z = Math.sqrt(1 - d2);
            const shade = Math.max(0, -dx * L[0] - dy * L[1] + z * L[2]);
            let col = sun ? colors.warm : colors.dot, k = 0.14 + 0.86 * shade;
            if (tex) {
              const lon = Math.atan2(dx, z) + rot, lat = Math.asin(Math.max(-1, Math.min(1, dy)));
              const u = (((lon / TAU) % 1) + 1) % 1, v = lat / Math.PI + 0.5;
              const i = (Math.floor(v * (tex.n - 1)) * tex.n + Math.floor(u * (tex.n - 1))) * 4;
              let r = tex.data[i], gg = tex.data[i + 1], bb = tex.data[i + 2];
              // Light decides dot size; the cover only nudges it (an all-black cover must still read as a planet).
              k = (0.3 + 0.7 * shade) * (0.78 + 0.22 * ((0.3 * r + 0.59 * gg + 0.11 * bb) / 255));
              // Blend toward the theme's text colour so dark covers stay visible on dark backgrounds (and vice versa).
              const [tr, tg, tb] = colors.dotRGB, m = 0.38;
              r = r * (1 - m) + tr * m; gg = gg * (1 - m) + tg * m; bb = bb * (1 - m) + tb * m;
              const q = (c) => Math.min(255, Math.round(c / 24) * 24); // fewer colours => fewer fills
              col = `rgb(${q(r)},${q(gg)},${q(bb)})`;
            } else if (!sun) {
              const lon = Math.atan2(dx, z) + rot;
              k *= 0.72 + 0.28 * Math.sin(Math.asin(dy) * 9 + Math.sin(lon * 2) * 1.5); // gas-giant bands
            } else {
              k *= 0.85 + 0.15 * Math.sin(t * 1.3 + d2 * 6);
            }
            put(col, x, y, (g / 2) * Math.min(1, k * 1.05) * alpha);
          } else if (inRing) {
            const p = (ang / Math.PI + 1) / 2;
            const lvl = band(Math.abs(p - 0.5) * 2); // mirrored spectrum around the ring
            put(lvl > 0.45 ? colors.ring : colors.dot, x, y, (g / 2) * Math.min(1, 0.42 + lvl * 0.9) * alpha);
          }
        }
      }
      return buckets;
    }

    function drawBuckets(buckets) {
      for (const [col, arr] of buckets) {
        ctx.fillStyle = col;
        ctx.beginPath();
        for (let i = 0; i < arr.length; i += 3) {
          ctx.moveTo(arr[i] + arr[i + 2], arr[i + 1]);
          ctx.arc(arr[i], arr[i + 1], arr[i + 2], 0, TAU);
        }
        ctx.fill();
      }
    }

    explodeRef.current = () => {
      if (reduce || !W) return;
      const { cx, cy } = geom();
      const parts = [];
      for (const [col, arr] of planetDots(performance.now() / 1000)) {
        for (let i = 0; i < arr.length; i += 3) {
          if (arr[i + 2] < 0.7) continue;
          const x = arr[i], y = arr[i + 1], dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1;
          const sp = 1.5 + Math.random() * 3.5;
          parts.push({ x, y, r: arr[i + 2], col, vx: (dx / d) * sp + (Math.random() - 0.5) * 0.4, vy: (dy / d) * sp + (Math.random() - 0.5) * 0.4 });
        }
      }
      for (let i = 0; i < 140; i++) { // extra warp streaks from the core
        const an = Math.random() * TAU, sp = 2 + Math.random() * 5;
        parts.push({ x: cx + Math.cos(an) * 4, y: cy + Math.sin(an) * 4, r: 0.8 + Math.random(), col: colors.dot, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp });
      }
      boom = { start: performance.now(), parts };
    };

    function frame(now) {
      raf = requestAnimationFrame(frame);
      if (document.hidden || !W) return;
      if (now - colorsAt > 300) {
        colorsAt = now;
        const cs = getComputedStyle(canvas);
        const bg = cs.getPropertyValue('--bg').trim();
        const dot = cs.getPropertyValue('--text').trim();
        colors = {
          dot, dotRGB: toRGB(dot), warm: cs.getPropertyValue('--primary').trim(),
          ring: cs.getPropertyValue('--live').trim(), darkBg: lumOf(bg) < 0.45,
        };
      }
      if (props.current.cover !== texUrl) loadCover(props.current.cover);
      renderGrid();
      const t = now / 1000;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!boom) ctx.drawImage(grid, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (boom) {
        const e = (now - boom.start) / 1000;
        const fade = Math.max(0, 1 - Math.max(0, e - 0.45) / 0.6);
        if (fade > 0) {
          ctx.lineCap = 'round';
          ctx.globalAlpha = fade;
          const byCol = new Map();
          for (const p of boom.parts) {
            p.vx *= 1.085; p.vy *= 1.085; // accelerating: warp speed
            p.x += p.vx; p.y += p.vy;
            let arr = byCol.get(p.col);
            if (!arr) byCol.set(p.col, (arr = []));
            arr.push(p);
          }
          for (const [col, arr] of byCol) {
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            for (const p of arr) { ctx.moveTo(p.x - p.vx * 3.2, p.y - p.vy * 3.2); ctx.lineTo(p.x, p.y); }
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }
        if (e > 0.75) {
          const k = Math.min(1, (e - 0.75) / 0.6);
          drawBuckets(planetDots(t, k, 0.6 + 0.4 * k));
        }
        if (e > 1.6) boom = null;
        return;
      }
      drawBuckets(planetDots(reduce ? 0 : t));
    }
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, []);

  // A new explodeKey (song change, create/join) sets off the explosion.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    explodeRef.current?.();
  }, [explodeKey]);

  return <canvas ref={ref} className={`dither-planet ${className}`} aria-hidden />;
}
