// YouTube songs through the official IFrame player, kept in sync the same way as files:
// position = serverNow - startedAt. YouTube only allows coarse speed steps, so drift is fixed by seeking.
import { expectedPosition, untilStart } from './sync.js';

let apiPromise;
function loadApi() {
  if (window.YT?.Player) return Promise.resolve();
  apiPromise ??= new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { apiPromise = null; reject(new Error('Could not load YouTube')); };
    document.head.appendChild(s);
  });
  return apiPromise;
}

const PLAYING = 1, PAUSED = 2, BUFFERING = 3;

export class YouTubePlayer {
  constructor(container, clock, { onDuration, onUnplayable, onReady } = {}) {
    this.onReady = onReady;
    this.container = container;
    this.clock = clock;
    this.onDuration = onDuration;
    this.onUnplayable = onUnplayable;
    this.state = null;
    this.player = null;
    this.ready = false;
    this.unlocked = false;
    this.videoId = null;
    this.reported = new Set();
    this.drift = 0;
    this.lastSeek = 0;
    this.lead = 0.1; // seconds to aim ahead when seeking; tuned per device as it plays
    this.learn = false;
    this.timer = setInterval(() => this.correct(), 1000);
  }

  get playing() {
    return this.ready && this.player.getPlayerState?.() === PLAYING;
  }

  // Create the iframe the first time a YouTube song shows up.
  async ensure() {
    if (this.player || this.creating) return;
    this.creating = true;
    try {
      await loadApi();
    } catch {
      this.creating = false;
      return;
    }
    const host = document.createElement('div'); // YT replaces this node; keep it away from React
    this.container.appendChild(host);
    this.player = new window.YT.Player(host, {
      width: '100%',
      height: '100%',
      playerVars: { playsinline: 1, controls: 0, disablekb: 1, rel: 0, iv_load_policy: 3, fs: 0, origin: location.origin },
      events: {
        onReady: () => { this.ready = true; this.apply(); },
        onStateChange: (e) => this.onChange(e.data),
        onError: (e) => this.onError(e.data),
      },
    });
  }

  unlock() {
    this.unlocked = true;
    // Called from the tap: starting playback here satisfies mobile autoplay rules.
    if (this.ready && this.state?.song && !this.state.paused) this.player.playVideo();
    this.apply();
  }

  setState(state) {
    this.state = state;
    if (state?.song) this.ensure();
    this.apply();
  }

  apply() {
    if (!this.ready) return;
    const p = this.player, s = this.state;
    if (!s?.song) {
      if (this.videoId) { p.stopVideo(); this.videoId = null; }
      return;
    }
    clearTimeout(this.startTimer);
    const now = this.clock.now();
    const wait = untilStart(s, now);
    const pos = expectedPosition(s, now);
    if (wait > 0) {
      // Scheduled start: park at the start point, then play on the exact moment.
      const at = Math.max(0, (now - s.startedAt) / 1000 + wait);
      if (this.videoId !== s.song.youtubeId) {
        this.videoId = s.song.youtubeId;
        p.cueVideoById({ videoId: this.videoId, startSeconds: at });
      } else {
        if (p.getPlayerState() === PLAYING) p.pauseVideo();
        p.seekTo(at, true);
      }
      if (this.readyFor !== s.song.id) { this.readyFor = s.song.id; this.onReady?.(s.song.id); }
      this.startTimer = setTimeout(() => this.apply(), wait * 1000);
      return;
    }
    if (this.videoId !== s.song.youtubeId) {
      this.videoId = s.song.youtubeId;
      const opts = { videoId: this.videoId, startSeconds: s.paused ? pos : pos + this.lead };
      if (s.paused || !this.unlocked) p.cueVideoById(opts);
      else p.loadVideoById(opts);
      return;
    }
    if (s.paused) {
      if (p.getPlayerState() === PLAYING) p.pauseVideo();
      if (Math.abs(p.getCurrentTime() - pos) > 0.5) p.seekTo(pos, true);
      return;
    }
    if (!this.unlocked) return;
    if (p.getPlayerState() !== PLAYING && p.getPlayerState() !== BUFFERING) p.playVideo();
    this.correct(true);
  }

  // 2/100/101/150 = the video itself can't play here (bad id, removed, private, embedding blocked):
  // tell the server so the whole room skips it. Anything else (5 = player/network glitch) is local:
  // reload this device's player at the room's position instead of skipping for everyone.
  onError(code) {
    const s = this.state;
    if (!s?.song) return;
    if ([2, 100, 101, 150].includes(code)) {
      this.onUnplayable?.(s.song.id);
      return;
    }
    if (Date.now() - (this.lastReload ?? 0) < 5000) return;
    this.lastReload = Date.now();
    setTimeout(() => {
      if (this.state !== s || s.paused) return;
      this.player.loadVideoById({ videoId: s.song.youtubeId, startSeconds: expectedPosition(s, this.clock.now()) + this.lead });
    }, 1500);
  }

  onChange(st) {
    const s = this.state;
    if (st === BUFFERING) this.bufferingSince ??= Date.now();
    else this.bufferingSince = null;
    if (st === PLAYING && s?.song) {
      // Unknown length (pasted link without API key): report the real one once.
      if (!s.song.duration && !this.reported.has(s.song.id)) {
        const d = this.player.getDuration();
        if (d > 0) { this.reported.add(s.song.id); this.onDuration?.(s.song.id, d); }
      }
      // Just started, or back from an ad / buffering: jump to the room's position.
      this.correct(true);
    }
    if (st === PAUSED && s?.song && !s.paused && this.unlocked) {
      // Paused by something other than the room (e.g. autoplay policy): try again.
      setTimeout(() => this.state === s && !s.paused && this.player.playVideo(), 300);
    }
  }

  correct(force = false) {
    const s = this.state;
    if (!this.ready || !s?.song || s.paused || !this.unlocked) return;
    if (untilStart(s, this.clock.now()) > 0) return;
    if (this.player.getPlayerState() !== PLAYING) {
      this.drift = null; // loading / buffering / ad
      // Stuck buffering (slow network after a seek): ask again for where the room is *now*.
      if (this.bufferingSince && Date.now() - this.bufferingSince > 8000 && Date.now() - this.lastSeek > 8000) {
        this.lastSeek = Date.now();
        this.bufferingSince = Date.now();
        this.player.seekTo(expectedPosition(s, this.clock.now()) + this.lead, true);
      }
      return;
    }
    const expected = expectedPosition(s, this.clock.now());
    const diff = this.player.getCurrentTime() - expected;
    this.drift = diff;
    const sinceSeek = Date.now() - this.lastSeek;
    // Learn how late a seek lands on this device (network + decoder), so the next one aims ahead by that much.
    if (this.learn && sinceSeek > 1500 && Math.abs(diff) < 3) {
      this.lead = Math.min(1.5, Math.max(-0.3, this.lead - diff));
      this.learn = false;
    }
    // Don't hammer seekTo: give each seek time to land (a forced check still waits a little).
    if (Math.abs(diff) > 0.2 && sinceSeek > (force ? 800 : 3000)) {
      this.lastSeek = Date.now();
      this.learn = true;
      this.player.seekTo(expected + this.lead, true);
    }
  }

  destroy() {
    clearInterval(this.timer);
    clearTimeout(this.startTimer);
    try { this.player?.destroy(); } catch { /* already gone */ }
  }
}
