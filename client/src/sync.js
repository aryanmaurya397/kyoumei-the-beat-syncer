// Clock sync + drift-corrected playback.
// Every device plays its own copy of the file. Sync comes from all devices agreeing on
// "the song started at server time T", so position = serverNow - T.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createClock(socket) {
  let offset = 0;
  let rtt = null;
  return {
    now: () => Date.now() + offset,
    get offset() { return offset; },
    get rtt() { return rtt; },
    // NTP-style: several pings, trust the one with the lowest round trip.
    async sync(samples = 6) {
      let best = null;
      for (let i = 0; i < samples; i++) {
        const t0 = Date.now();
        try {
          const server = await socket.timeout(3000).emitWithAck('time:ping');
          const r = Date.now() - t0;
          if (!best || r < best.r) best = { r, off: server - (t0 + r / 2) };
        } catch { /* lost ping, ignore */ }
        await sleep(60);
      }
      if (best) {
        offset = best.off;
        rtt = best.r;
      }
    },
  };
}

export function expectedPosition(state, now) {
  if (!state?.song) return 0;
  if (state.paused) return state.pausedPos;
  // duration 0 = not known yet (YouTube link pasted without an API key)
  return Math.min(Math.max(0, (now - state.startedAt) / 1000), state.song.duration || Infinity);
}

// A tiny silent WAV. Playing it inside a tap "unlocks" the <audio> element on iOS and Android,
// so later play() calls that don't come from a tap are allowed.
function silentWav() {
  const n = 800, b = new DataView(new ArrayBuffer(44 + n));
  const s = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); b.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 8000, true); b.setUint32(28, 8000, true);
  b.setUint16(32, 1, true); b.setUint16(34, 8, true); s(36, 'data'); b.setUint32(40, n, true);
  for (let i = 0; i < n; i++) b.setUint8(44 + i, 128);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}

export class SyncedPlayer {
  constructor(audio, clock) {
    this.audio = audio;
    this.clock = clock;
    this.state = null;
    this.unlocked = false;
    this.loadedSrc = null;
    this.drift = 0; // seconds, + means we're ahead
    this.onBlocked = null;
    audio.preload = 'auto';
    this._onMeta = () => this.apply();
    audio.addEventListener('loadedmetadata', this._onMeta);
    this.timer = setInterval(() => this.correct(), 1000);
  }

  // Route the <audio> element through an AnalyserNode so the UI can react to the beat.
  // Must run inside the user's tap, or the AudioContext starts suspended (and the audio silent).
  setupAnalyser() {
    if (this.ctx) {
      this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      const ctx = new AC();
      const source = ctx.createMediaElementSource(this.audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024; // ~43 Hz per bin at 44.1 kHz
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      ctx.resume();
      this.ctx = ctx;
      this.analyser = analyser;
      // Browsers can suspend the context (e.g. tab in background); audio flows through it, so wake it.
      this.audio.addEventListener('play', () => ctx.state !== 'running' && ctx.resume());
    } catch {
      /* no visualizer, audio still plays directly */
    }
  }

  async unlock() {
    const a = this.audio;
    this.setupAnalyser();
    a.src = silentWav();
    try { await a.play(); } catch { /* some browsers still refuse; apply() will retry */ }
    a.pause();
    this.unlocked = true;
    this.loadedSrc = null;
    this.apply();
  }

  setState(state) {
    this.state = state;
    this.apply();
  }

  // Make the <audio> element match the room state right now.
  apply() {
    if (!this.unlocked) return;
    const a = this.audio, s = this.state;
    if (!s?.song) {
      a.pause();
      return;
    }
    const src = `/media/${s.song.file}`;
    if (this.loadedSrc !== src) {
      this.loadedSrc = src;
      a.src = src;
      a.load(); // loadedmetadata calls apply() again
      return;
    }
    if (a.readyState < 1) return;
    const pos = expectedPosition(s, this.clock.now());
    a.playbackRate = 1;
    if (s.paused || (s.song.duration && pos >= s.song.duration)) {
      a.pause();
      if (Math.abs(a.currentTime - pos) > 0.05) a.currentTime = pos;
      return;
    }
    if (Math.abs(a.currentTime - pos) > 0.25) a.currentTime = pos;
    if (a.paused) a.play().catch(() => this.onBlocked?.());
  }

  // Runs every second. Small drift: speed up or slow down a little (inaudible). Big drift: jump.
  correct() {
    const a = this.audio, s = this.state;
    if (!this.unlocked || !s?.song || s.paused || a.paused || a.seeking || a.readyState < 3) return;
    const diff = a.currentTime - expectedPosition(s, this.clock.now());
    this.drift = diff;
    if (Math.abs(diff) > 0.3) {
      a.playbackRate = 1;
      a.currentTime = expectedPosition(s, this.clock.now());
    } else if (Math.abs(diff) > 0.04) {
      a.playbackRate = diff > 0 ? 0.97 : 1.03;
    } else {
      a.playbackRate = 1;
    }
  }

  destroy() {
    clearInterval(this.timer);
    this.ctx?.close();
    this.audio.removeEventListener('loadedmetadata', this._onMeta);
    this.audio.pause();
  }
}
