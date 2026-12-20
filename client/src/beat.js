// Beat-reactive UI. Every frame it reads the analyser and writes three CSS variables on `target`:
//   --bass   0..1  low-end energy right now
//   --level  0..1  smoothed overall loudness
//   --pulse  0..1  jumps to 1 on a detected beat, then decays
// CSS uses them for glows/scales (no React re-render per frame). It also draws bars on `canvas`.

const avgRange = (d, a, b) => {
  let s = 0;
  for (let i = a; i <= b; i++) s += d[i];
  return s / (b - a + 1);
};

export function startBeat(player, target, canvas) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let raf, data, smoothBars;
  let avgBass = 0, pulse = 0, level = 0, lastBeat = 0;
  const BARS = 48;

  function frame(t) {
    raf = requestAnimationFrame(frame);
    const an = player.analyser;
    const playing = !!an && !player.audio.paused;
    let bass = 0, mid = 0;

    if (playing) {
      data ??= new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(data);
      bass = avgRange(data, 1, 4) / 255; // ~40–200 Hz: kick and bass
      mid = avgRange(data, 5, 80) / 255;
    }

    // A beat is a bass spike well above the recent average, at most ~5 per second.
    avgBass = avgBass * 0.94 + bass * 0.06;
    if (playing && bass > 0.3 && bass > avgBass * 1.18 && t - lastBeat > 200) {
      pulse = 1;
      lastBeat = t;
    }
    pulse *= 0.9;
    level = level * 0.85 + (bass * 0.55 + mid * 0.45) * 0.15;

    if (!reduce) {
      target.style.setProperty('--bass', bass.toFixed(3));
      target.style.setProperty('--pulse', pulse.toFixed(3));
      target.style.setProperty('--level', level.toFixed(3));
    }
    if (canvas) drawBars(playing);
  }

  function drawBars(playing) {
    const dpr = devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    smoothBars ??= new Float32Array(BARS);

    const gap = 3, bw = (w - gap * (BARS - 1)) / BARS;
    const grad = g.createLinearGradient(0, h, 0, 0);
    grad.addColorStop(0, '#3A506B');
    grad.addColorStop(0.55, '#D97706');
    grad.addColorStop(1, '#F4D6B0');
    g.fillStyle = grad;

    for (let i = 0; i < BARS; i++) {
      let v = 0;
      if (playing && data) {
        // Log-spaced bins so bass and treble each get a fair share of bars.
        const a = Math.floor(Math.pow(i / BARS, 2) * 300) + 1;
        const b = Math.max(a, Math.floor(Math.pow((i + 1) / BARS, 2) * 300));
        v = avgRange(data, a, b) / 255;
      }
      smoothBars[i] = Math.max(v, smoothBars[i] * 0.88);
      const bh = Math.max(2, smoothBars[i] * h);
      const x = i * (bw + gap);
      g.beginPath();
      g.roundRect(x, h - bh, bw, bh, Math.min(3, bw / 2));
      g.fill();
    }
  }

  raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(raf);
}
