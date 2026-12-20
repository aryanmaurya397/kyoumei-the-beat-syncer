// Beat-reactive UI. Every frame it reads the analyser and writes three CSS variables on `target`:
//   --bass   0..1  low-end energy right now
//   --level  0..1  smoothed overall loudness
//   --pulse  0..1  jumps to 1 on a detected beat, then decays
// CSS uses them for glows/scales (no React re-render per frame). It also draws the visualizer:
// bars (a strip) and/or a ring around the album disc (Minima's circle mode), in the theme's colours.
//
// YouTube audio can't be analysed (cross-origin), so while a YouTube song plays it shows a soft,
// slow "breathing" animation instead of the real beat.

const avgRange = (d, a, b) => {
  let s = 0;
  for (let i = a; i <= b; i++) s += d[i];
  return s / (b - a + 1);
};

export function startBeat({ player, yt, target, barsRef, ringRef }) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const BARS = 48, RING = 72;
  let raf, data, smooth = new Float32Array(Math.max(BARS, RING));
  let avgBass = 0, pulse = 0, level = 0, lastBeat = 0;
  let colors = { a: '#D97706', b: '#F4D6B0', c: '#3A506B' }, colorsAt = 0;

  function readColors(t) {
    if (t - colorsAt < 300) return;
    colorsAt = t;
    const cs = getComputedStyle(target);
    colors = { a: cs.getPropertyValue('--primary').trim(), b: cs.getPropertyValue('--text').trim(), c: cs.getPropertyValue('--line').trim() };
  }

  // Values 0..1 per band, from real audio or the YouTube idle animation.
  function band(i, n, t, mode) {
    if (mode === 'audio') {
      const a = Math.floor(Math.pow(i / n, 2) * 300) + 1;
      const b = Math.max(a, Math.floor(Math.pow((i + 1) / n, 2) * 300));
      return avgRange(data, a, b) / 255;
    }
    if (mode === 'idle') {
      const x = i / n;
      return 0.18 + 0.14 * Math.sin(t / 520 + x * 9) * Math.sin(t / 1300 + x * 3) + 0.06 * Math.sin(t / 260 + x * 21);
    }
    return 0;
  }

  function frame(t) {
    raf = requestAnimationFrame(frame);
    readColors(t);
    const an = player.analyser;
    const audioOn = !!an && !player.audio.paused;
    const ytOn = !!yt?.playing;
    const mode = audioOn ? 'audio' : ytOn ? 'idle' : 'off';
    let bass = 0, mid = 0;

    if (mode === 'audio') {
      data ??= new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(data);
      bass = avgRange(data, 1, 4) / 255; // ~40–200 Hz: kick and bass
      mid = avgRange(data, 5, 80) / 255;
      // A beat is a bass spike well above the recent average, at most ~5 per second.
      avgBass = avgBass * 0.94 + bass * 0.06;
      if (bass > 0.3 && bass > avgBass * 1.18 && t - lastBeat > 200) {
        pulse = 1;
        lastBeat = t;
      }
    } else if (mode === 'idle') {
      // Gentle breathing: no fake "beats", just a slow swell.
      bass = 0.25 + 0.15 * Math.sin(t / 900);
      mid = 0.3;
      pulse = Math.max(pulse, 0.18 + 0.12 * Math.sin(t / 900));
    }
    pulse *= 0.9;
    level = level * 0.85 + (bass * 0.55 + mid * 0.45) * 0.15;

    if (!reduce) {
      target.style.setProperty('--bass', bass.toFixed(3));
      target.style.setProperty('--pulse', pulse.toFixed(3));
      target.style.setProperty('--level', level.toFixed(3));
    }
    const bars = barsRef.current, ring = ringRef.current;
    if (bars?.clientWidth) drawBars(bars, t, mode);
    if (ring?.clientWidth) drawRing(ring, t, mode);
  }

  function fit(canvas) {
    const dpr = devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    return [g, w, h];
  }

  function drawBars(canvas, t, mode) {
    const [g, w, h] = fit(canvas);
    const gap = 3, bw = (w - gap * (BARS - 1)) / BARS;
    const grad = g.createLinearGradient(0, h, 0, 0);
    grad.addColorStop(0, colors.c);
    grad.addColorStop(0.55, colors.a);
    grad.addColorStop(1, colors.b);
    g.fillStyle = grad;
    for (let i = 0; i < BARS; i++) {
      smooth[i] = Math.max(band(i, BARS, t, mode), smooth[i] * 0.88);
      const bh = Math.max(2, smooth[i] * h);
      g.beginPath();
      g.roundRect(i * (bw + gap), h - bh, bw, bh, Math.min(3, bw / 2));
      g.fill();
    }
  }

  // Ring of bars around the disc; mirrored so it's symmetric left/right.
  function drawRing(canvas, t, mode) {
    const [g, w, h] = fit(canvas);
    const cx = w / 2, cy = h / 2, r0 = Math.min(w, h) / 2 - 40, maxLen = 34;
    g.lineCap = 'round';
    g.lineWidth = Math.max(2, (2 * Math.PI * r0) / RING / 2.2);
    const half = RING / 2;
    for (let i = 0; i < RING; i++) {
      const k = i < half ? i : RING - 1 - i; // mirror
      const v = band(k, half, t, mode);
      smooth[i] = Math.max(v, smooth[i] * 0.86);
      const len = 3 + smooth[i] * maxLen;
      const ang = (i / RING) * Math.PI * 2 - Math.PI / 2;
      const cos = Math.cos(ang), sin = Math.sin(ang);
      g.strokeStyle = smooth[i] > 0.55 ? colors.b : colors.a;
      g.globalAlpha = 0.45 + smooth[i] * 0.55;
      g.beginPath();
      g.moveTo(cx + cos * (r0 + 4), cy + sin * (r0 + 4));
      g.lineTo(cx + cos * (r0 + 4 + len), cy + sin * (r0 + 4 + len));
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(raf);
}
