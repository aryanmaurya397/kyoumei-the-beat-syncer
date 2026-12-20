// Liquid pillars (video effect #3 "Liquid distortion", on top of Minima's shape layouts).
//
// The shapes are drawn into a small offscreen canvas, then copied to the screen in thin horizontal
// strips, each strip shifted sideways by a travelling sine wave. Straight pillars become wobbling,
// melting liquid bars. Cheap enough for phones (a few hundred drawImage calls, no SVG filters).
//
// The wave grows with:   mouse speed (strongest near the cursor's height)  ·  --bass / --pulse in a
// room (beat.js)  ·  melt() for transitions (shapes also slide down and stretch, like "Melt.").

const lerp = (a, b, t) => a + (b - a) * t;
const parseColor = (() => {
  const c = document.createElement('canvas').getContext('2d');
  return (str) => {
    c.fillStyle = '#000';
    c.fillStyle = str || '#000';
    const v = c.fillStyle; // normalised to #rrggbb or rgba()
    if (v.startsWith('#')) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
    return v.match(/[\d.]+/g).slice(0, 3).map(Number);
  };
})();

let meltUntil = 0;
// Trigger the melt on every liquid scene (home -> room transition).
export function melt(ms = 1100) {
  meltUntil = performance.now() + ms;
}

/**
 * @param canvas   target canvas (sized to its CSS box)
 * @param geo      (i, W, H) => {x,y,w,h,r} target geometry for shape i (Minima layouts)
 * @param colors   () => array of 5 CSS colours for the shapes
 * @param beatEl   element whose --bass/--pulse to follow (optional)
 */
export function createLiquid(canvas, { geo, colors, beatEl }) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ctx = canvas.getContext('2d');
  const buf = document.createElement('canvas');
  const bctx = buf.getContext('2d');
  let W = 0, H = 0, scale = 0.5;
  let shapes = null; // current (animated) geometry
  let cols = null, colsAt = 0;
  let raf = 0, last = performance.now();
  let energy = 0, mouseY = -1e4, mx = 0, my = 0;
  let geoFn = geo;

  function resize() {
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    if (!W || !H) return;
    canvas.width = W;
    canvas.height = H;
    scale = W < 700 ? 0.5 : 0.4; // offscreen resolution; soft edges read as "liquid" anyway
    buf.width = Math.ceil(W * scale);
    buf.height = Math.ceil(H * scale);
  }

  const onMove = (e) => {
    const dx = e.movementX ?? 0, dy = e.movementY ?? 0;
    energy = Math.min(1.6, energy + Math.hypot(dx, dy) / 260);
    const r = canvas.getBoundingClientRect();
    mouseY = e.clientY - r.top;
    mx = (e.clientX / innerWidth) * 2 - 1;
    my = (e.clientY / innerHeight) * 2 - 1;
  };
  addEventListener('pointermove', onMove, { passive: true });
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  function readBeat() {
    if (!beatEl) return [0, 0];
    const cs = getComputedStyle(beatEl);
    return [parseFloat(cs.getPropertyValue('--bass')) || 0, parseFloat(cs.getPropertyValue('--pulse')) || 0];
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (document.hidden || !W) return;
    const dt = Math.min(50, now - last) / 16.7;
    last = now;
    const t = now / 1000;

    // geometry eases towards the layout (palette switch = 0.9 s morph)
    const target = [0, 1, 2, 3, 4].map((i) => geoFn(i, W, H));
    if (!shapes) shapes = target.map((g) => ({ ...g }));
    const k = 1 - Math.pow(1 - 0.07, dt);
    shapes.forEach((s, i) => { for (const key of ['x', 'y', 'w', 'h', 'r']) s[key] = lerp(s[key], target[i][key], k); });

    // colours glide too
    if (now - colsAt > 200 || !cols) {
      colsAt = now;
      const want = colors().map(parseColor);
      cols = cols ? cols : want.map((c) => [...c]);
      cols.want = want;
    }
    cols.forEach((c, i) => { for (let j = 0; j < 3; j++) c[j] = lerp(c[j], cols.want[i][j], 0.08 * dt); });

    const [bass, pulse] = readBeat();
    energy *= Math.pow(0.95, dt);
    const meltAmt = Math.max(0, Math.min(1, (meltUntil - now) / 1100));
    const meltK = meltAmt > 0 ? Math.sin(meltAmt * Math.PI) : 0; // up then back down

    // 1) shapes -> offscreen buffer
    bctx.setTransform(scale, 0, 0, scale, 0, 0);
    bctx.clearRect(0, 0, W, H);
    shapes.forEach((s, i) => {
      const float = reduce ? 0 : Math.sin(t * 0.8 + i * 1.7) * 10;
      const depth = [14, 26, 10, 32, 18][i];
      const x = s.x + mx * depth;
      const breathe = 1 + bass * 0.22 + pulse * 0.06;
      let h = s.h * breathe, y = s.y + float + my * depth * 0.6 + (s.h - h);
      y += meltK * H * 0.25;
      h *= 1 + meltK * 0.6;
      bctx.fillStyle = `rgb(${cols[i].map(Math.round).join(',')})`;
      bctx.beginPath();
      bctx.roundRect(x, y, s.w, h, Math.min(s.r, s.w / 2, h / 2));
      bctx.fill();
    });

    // 2) buffer -> screen in wavy strips
    ctx.clearRect(0, 0, W, H);
    const strip = W < 700 ? 6 : 4;
    const base = reduce ? 0 : 5 + bass * 26 + pulse * 18 + meltK * 90;
    for (let y = 0; y < H; y += strip) {
      // the cursor makes a local swell, like dragging a finger through water
      const near = Math.exp(-((y - mouseY) ** 2) / (2 * 140 * 140));
      const amp = base + energy * 70 * (0.35 + near);
      const off = amp * (Math.sin(y * 0.016 + t * 1.9) + 0.4 * Math.sin(y * 0.047 - t * 2.7) + 0.25 * Math.sin(y * 0.11 + t * 4.1));
      ctx.drawImage(buf, 0, y * scale, buf.width, strip * scale, off, y, W, strip);
    }
  }
  raf = requestAnimationFrame(frame);

  return {
    setGeo(fn) { geoFn = fn; },
    destroy() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      removeEventListener('pointermove', onMove);
    },
  };
}
