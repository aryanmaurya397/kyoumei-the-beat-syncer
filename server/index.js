import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Server } from 'socket.io';
import sharp from 'sharp';
import { hasStream, streamAll, streamPath } from './stream.js';
import * as store from './db.js';
import { libraryRouter } from './upload.js';
import { songsRouter } from './songs.js';
import { youtubeRouter, resolve as resolveYoutube, parseYoutubeId } from './youtube.js';

const PORT = Number(process.env.PORT) || 3001;
const CODE_RE = /^\d{6}$/;

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });
app.use(express.json());

// ---------- Live playback state (in memory, one per active room) ----------
// The server never streams audio. It only remembers WHEN the current song started
// (startedAt, in server ms). Every client works out the position as now - startedAt.
const live = new Map();

function getLive(code) {
  let l = live.get(code);
  if (!l) {
    l = {
      queue: [], // song ids in play order
      index: -1,
      playlistId: null,
      startedAt: 0, // server ms at which position 0 would have played
      paused: true,
      pausedPos: 0, // seconds, used while paused
      version: 0,
      timer: null,
      banned: new Set(),
    };
    live.set(code, l);
  }
  return l;
}

const currentSong = (code, l) => (l.index >= 0 ? store.getSong(code, l.queue[l.index]) : undefined);
const positionOf = (l, now = Date.now()) => (l.paused ? l.pausedPos : (now - l.startedAt) / 1000);

function publicState(code) {
  const l = getLive(code);
  const song = currentSong(code, l) ?? null;
  return {
    song,
    queue: l.queue,
    index: l.index,
    playlistId: l.playlistId,
    paused: l.paused || !song,
    startedAt: l.startedAt,
    pausedPos: l.pausedPos,
    version: l.version,
    serverTime: Date.now(),
  };
}

// Before a new song's scheduled start, check every active device is ready; if not, push the
// start back by a second (until 6 s have passed), so a slow phone doesn't start late.
function scheduleGate(code) {
  const l = getLive(code);
  clearTimeout(l.gateTimer);
  if (!l.gateOpen || l.paused) return;
  l.gateTimer = setTimeout(async () => {
    if (!l.gateOpen || l.paused) return;
    const sockets = await io.in(code).fetchSockets();
    const active = new Set(sockets.filter((s) => s.data.active).map((s) => s.data.clientId));
    const missing = [...active].filter((id) => !l.ready.has(id));
    if (missing.length && Date.now() < l.gateUntil) {
      l.startedAt += 1000;
      broadcastState(code);
    } else {
      l.gateOpen = false;
    }
  }, Math.max(0, l.startedAt - Date.now() - 250));
}

function broadcastState(code) {
  const l = getLive(code);
  l.version++;
  scheduleAutoNext(code);
  scheduleGate(code);
  io.to(code).emit('state', publicState(code));
}

// The server owns "song ended → next song", so every device moves on together.
function scheduleAutoNext(code) {
  const l = getLive(code);
  clearTimeout(l.timer);
  l.timer = null;
  const song = currentSong(code, l);
  if (!song || l.paused || !song.duration) return; // YouTube link with unknown length: wait for a client to report it
  const remainingMs = (song.duration - positionOf(l)) * 1000;
  l.timer = setTimeout(() => {
    advance(code, +1, true);
    broadcastState(code);
  }, Math.max(0, remainingMs) + 250);
}

// Every start (new song, resume, seek) is scheduled this far in the future, so slow devices
// (phones through the tunnel) can load before the first note and everyone begins together.
const START_LEAD_MS = 1500;

function startAt(l, index, pos = 0) {
  if (index !== l.index) l.nextSlot = index + 1; // "Add to Up next" inserts here, in order
  // New song: wait (up to 6 s) until every active device says it has loaded enough to play.
  if (pos === 0) { l.ready = new Set(); l.gateUntil = Date.now() + 6000; l.gateOpen = true; }
  l.index = index;
  l.paused = false;
  l.pausedPos = 0;
  l.startedAt = Date.now() - pos * 1000 + START_LEAD_MS;
}

function advance(code, dir, auto = false) {
  const l = getLive(code);
  l.queue = l.queue.filter((id) => store.getSong(code, id)); // drop deleted songs
  if (!l.queue.length) {
    l.index = -1;
    l.paused = true;
    return;
  }
  // "Previous" more than 3s into a song restarts it, like most players.
  if (dir < 0 && !auto && positionOf(l) > 3) return startAt(l, Math.max(l.index, 0));
  const next = (Math.max(l.index, 0) + dir + l.queue.length) % l.queue.length; // playlist loops
  startAt(l, next);
}

// ---------- REST ----------
app.post('/api/rooms', (_req, res) => {
  let code;
  do code = String(crypto.randomInt(100000, 1000000));
  while (store.getRoom(code));
  const adminToken = crypto.randomBytes(24).toString('hex');
  store.createRoom(code, adminToken);
  res.json({ code, adminToken });
});

app.get('/api/rooms/:code', (req, res) => {
  const ok = CODE_RE.test(req.params.code) && !!store.getRoom(req.params.code);
  res.status(ok ? 200 : 404).json({ exists: ok });
});

// The default library, playable in every room. Clients fetch it once and refetch when told it changed.
app.get('/api/library', (_req, res) => res.json(store.getLibrary(store.GLOBAL)));

// Checks the library password (it is the admin token of the 'global' pseudo-room).
app.post('/api/library/login', async (req, res) => {
  const ok = typeof req.body?.password === 'string' && req.body.password === store.libraryPassword();
  if (!ok) await new Promise((r) => setTimeout(r, 800)); // slow down guessing
  res.status(ok ? 200 : 403).json({ ok });
});

function onLibraryChange(code, { deletedSongId, editedSongId } = {}) {
  streamAll(); // light copies for anything new
  if (code === store.GLOBAL) io.emit('globalLibrary');
  else io.to(code).emit('library', store.getLibrary(code));
  // If the song that was deleted is playing somewhere, skip ahead there.
  for (const [roomCode, l] of live) {
    if (deletedSongId && l.queue[l.index] === deletedSongId && (code === store.GLOBAL || code === roomCode)) {
      advance(roomCode, +1, true);
      broadcastState(roomCode);
    } else if (editedSongId && l.queue[l.index] === editedSongId) {
      io.to(roomCode).emit('state', publicState(roomCode)); // new title, same timing
    }
  }
}
app.use('/api/rooms/:code', libraryRouter(onLibraryChange));
app.use('/api', songsRouter(onLibraryChange));

// `npm run import` writes to the database from another process. PRAGMA data_version changes
// when that happens, so poll it and tell every client to refetch the default library.
let lastDataVersion = store.dataVersion();
setInterval(() => {
  const v = store.dataVersion();
  if (v !== lastDataVersion) {
    lastDataVersion = v;
    io.emit('globalLibrary');
    streamAll();
  }
}, 4000);

app.use('/api/youtube', youtubeRouter());

// Embedded album art, extracted at upload/import time, served as small WebP thumbnails
// (originals are often 0.5–1.5 MB, which would compete with the music on a phone).
// ?s=96 for list rows, default 480 for the big disc / background. Made once, cached on disk.
const THUMB_SIZES = new Set([96, 480]);
const thumbJobs = new Map();
function thumb(src, size) {
  const out = path.join(store.COVERS_DIR, `t${size}-${path.parse(src).name}.webp`);
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (!thumbJobs.has(out)) {
    thumbJobs.set(out, sharp(path.join(store.COVERS_DIR, src))
      .resize(size, size, { fit: 'cover' })
      .webp({ quality: size > 200 ? 78 : 70 })
      .toFile(out)
      .then(() => out)
      .finally(() => thumbJobs.delete(out)));
  }
  return thumbJobs.get(out);
}
app.get('/api/cover/:id', async (req, res) => {
  const file = store.coverFile(Number(req.params.id));
  if (!file) return res.sendStatus(404);
  const size = THUMB_SIZES.has(Number(req.query.s)) ? Number(req.query.s) : 480;
  res.set('Cache-Control', 'public, max-age=2592000, immutable');
  try {
    res.sendFile(await thumb(path.basename(file), size));
  } catch {
    res.sendFile(path.join(store.COVERS_DIR, path.basename(file))); // unusual image format: send the original
  }
});

// Audio files. express.static supports Range requests, which seeking needs.
// MP3s usually start with an ID3 tag holding the album art (often 0.5–1.5 MB). A player can't
// make a sound until it has downloaded all of that, so stream MP3s *without* the leading tag:
// audio starts with the first frame. Covers are served separately (/api/cover).
const tagSizes = new Map();
function id3Size(file) {
  if (tagSizes.has(file)) return tagSizes.get(file);
  let size = 0;
  try {
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(10);
    fs.readSync(fd, b, 0, 10, 0);
    fs.closeSync(fd);
    if (b.toString('latin1', 0, 3) === 'ID3') {
      size = 10 + (((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127)) + (b[5] & 0x10 ? 10 : 0);
    }
  } catch { /* unreadable: serve as-is */ }
  tagSizes.set(file, size);
  return size;
}

app.get('/media/:file', (req, res, next) => {
  const name = path.basename(req.params.file);
  if (!name.endsWith('.mp3') && !hasStream(name)) return next();
  // Light 128 kbps copy if it exists (see stream.js), else the original minus its tag.
  const full = hasStream(name) ? streamPath(name) : path.join(store.UPLOADS_DIR, name);
  let st;
  try { st = fs.statSync(full); } catch { return next(); }
  const skip = id3Size(full) < st.size ? id3Size(full) : 0;
  const total = st.size - skip;
  res.set({
    'Accept-Ranges': 'bytes',
    'Content-Type': 'audio/mpeg',
    'Cache-Control': 'public, max-age=2592000',
    ETag: `"${st.size}-${Math.round(st.mtimeMs)}-${skip}"`,
  });
  if (req.fresh) return res.status(304).end();
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0, end = total - 1;
  if (m) {
    if (m[1] === '' && m[2] !== '') start = Math.max(0, total - Number(m[2])); // suffix range
    else { start = Number(m[1] || 0); if (m[2] !== '') end = Math.min(Number(m[2]), total - 1); }
    if (start > end || start >= total) return res.status(416).set('Content-Range', `bytes */${total}`).end();
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${total}`);
  }
  res.set('Content-Length', String(end - start + 1));
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(full, { start: skip + start, end: skip + end }).pipe(res);
});
app.use('/media', express.static(store.UPLOADS_DIR, { maxAge: '30d', immutable: true }));

// Serve the built client in production.
const dist = path.resolve(import.meta.dirname, '../client/dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api|media|socket\.io).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

// ---------- Realtime ----------
async function broadcastMembers(code) {
  const sockets = await io.in(code).fetchSockets();
  const byClient = new Map();
  for (const s of sockets) byClient.set(s.data.clientId, { clientId: s.data.clientId, name: s.data.name, role: s.data.role });
  const order = { admin: 0, dj: 1, listener: 2 };
  const members = [...byClient.values()].sort((a, b) => order[a.role] - order[b.role] || a.name.localeCompare(b.name));
  io.to(code).emit('members', members);
}

function canControl(socket) {
  const { code, role } = socket.data;
  if (!code) return false;
  if (role === 'admin' || role === 'dj') return true;
  return store.getRoom(code)?.open_control === 1;
}

const isAdmin = (socket) => socket.data.code && socket.data.role === 'admin';
const reply = (ack, payload) => typeof ack === 'function' && ack(payload);

io.on('connection', (socket) => {
  // Clock sync: the client sends several pings and keeps the one with the lowest round trip.
  socket.on('time:ping', (...args) => reply(args.at(-1), Date.now()));

  socket.on('room:join', ({ code, name, clientId, adminToken } = {}, ack) => {
    code = String(code ?? '');
    name = String(name ?? '').trim().slice(0, 30) || 'Guest';
    clientId = String(clientId ?? '').slice(0, 64);
    const room = CODE_RE.test(code) && store.getRoom(code);
    if (!room) return reply(ack, { ok: false, error: 'No room with that code' });
    if (!clientId) return reply(ack, { ok: false, error: 'Missing client id' });
    const l = getLive(code);
    const admin = adminToken && adminToken === room.admin_token;
    if (l.banned.has(clientId) && !admin) return reply(ack, { ok: false, error: 'You were removed from this room' });

    store.upsertMember(code, clientId, name);
    const role = admin ? 'admin' : store.getMember(code, clientId).role;
    socket.data = { code, clientId, name, role };
    socket.join(code);

    reply(ack, {
      ok: true,
      me: { clientId, name, role },
      openControl: room.open_control === 1,
      state: publicState(code),
      library: store.getLibrary(code),
    });
    broadcastMembers(code);
  });

  socket.on('state:get', (...args) => socket.data.code && reply(args.at(-1), publicState(socket.data.code)));

  // A YouTube song (by id or link) becomes a song row in this room. Title etc. come from YouTube, not the client.
  async function youtubeSongId(code, youtube) {
    const id = parseYoutubeId(youtube);
    if (!id) throw new Error('Not a YouTube link');
    const info = await resolveYoutube(id);
    const songId = store.upsertYoutubeSong(code, info);
    io.to(code).emit('library', store.getLibrary(code));
    return songId;
  }

  socket.on('control', async ({ action, songId, playlistId, pos, youtube } = {}, ack) => {
    if (!canControl(socket)) return reply(ack, { ok: false, error: 'The admin has not given you control' });
    const { code } = socket.data;
    const l = getLive(code);

    if (youtube != null && (action === 'play' || action === 'enqueue')) {
      try {
        songId = await youtubeSongId(code, youtube);
      } catch (e) {
        return reply(ack, { ok: false, error: e.message });
      }
      if (action === 'play') action = 'playNow';
    }
    const song = currentSong(code, l);
    const dur = song?.duration || Infinity;

    switch (action) {
      case 'playNow': {
        // Play this song right away without losing the current queue: it goes in after the current song.
        const id = Number(songId);
        if (!store.getSong(code, id)) return reply(ack, { ok: false, error: 'Song not found' });
        if (l.index < 0 || !l.queue.length) {
          l.queue = [id];
          l.playlistId = null;
          startAt(l, 0);
        } else {
          l.queue.splice(l.index + 1, 0, id);
          startAt(l, l.index + 1);
        }
        break;
      }
      case 'enqueue': {
        const id = Number(songId);
        if (!store.getSong(code, id)) return reply(ack, { ok: false, error: 'Song not found' });
        if (l.index < 0 || !l.queue.length) {
          l.queue = [id];
          l.playlistId = null;
          startAt(l, 0);
          break;
        }
        const slot = Math.min(Math.max(l.nextSlot ?? l.index + 1, l.index + 1), l.queue.length);
        l.queue.splice(slot, 0, id);
        l.nextSlot = slot + 1;
        break;
      }
      case 'play': {
        // Play a song: the queue becomes the playlist it was picked from, or the whole library.
        const pl = playlistId != null ? store.getPlaylist(code, Number(playlistId)) : null;
        const queue = pl ? store.playlistSongIds(pl.id) : store.playableSongIds(code);
        let index = songId != null ? queue.indexOf(Number(songId)) : 0;
        if (index < 0 || !queue.length) return reply(ack, { ok: false, error: 'Song not found' });
        l.queue = queue;
        l.playlistId = pl?.id ?? null;
        startAt(l, index);
        break;
      }
      case 'pause':
        if (!song || l.paused) break;
        l.pausedPos = Math.max(0, Math.min(positionOf(l), dur));
        l.paused = true;
        break;
      case 'resume':
        if (!song) {
          // Nothing loaded yet: start the whole library.
          l.queue = store.playableSongIds(code);
          l.playlistId = null;
          if (l.queue.length) startAt(l, 0);
          break;
        }
        if (l.paused) startAt(l, l.index, l.pausedPos);
        break;
      case 'seek': {
        if (!song) break;
        const p = Math.max(0, Math.min(Number(pos) || 0, dur - 0.5));
        if (l.paused) l.pausedPos = p;
        else l.startedAt = Date.now() - p * 1000 + START_LEAD_MS; // everyone jumps together
        break;
      }
      case 'next':
        advance(code, +1);
        break;
      case 'prev':
        advance(code, -1);
        break;
      default:
        return reply(ack, { ok: false, error: 'Unknown action' });
    }
    broadcastState(code);
    reply(ack, { ok: true });
  });

  // This device has tapped "start audio" (only those count for the ready gate).
  socket.on('player:active', () => { socket.data.active = true; });
  // This device has buffered the upcoming song.
  socket.on('song:ready', ({ songId } = {}) => {
    const { code, clientId } = socket.data;
    const l = code && live.get(code);
    if (!l?.gateOpen || l.queue[l.index] !== Number(songId)) return;
    l.ready.add(clientId);
  });

  // A client's YouTube player knows the real length of a pasted link; the first report fills it in.
  socket.on('song:duration', ({ songId, duration } = {}) => {
    const { code } = socket.data;
    const d = Number(duration);
    if (!code || !(d > 0 && d < 36000)) return;
    if (store.setSongDuration(Number(songId), d)) {
      io.to(code).emit('library', store.getLibrary(code));
      if (currentSong(code, getLive(code))?.id === Number(songId)) broadcastState(code);
    }
  });

  // The embed refused to play (blocked by the uploader, removed…): skip it for everyone.
  socket.on('song:unplayable', ({ songId } = {}) => {
    const { code } = socket.data;
    const l = code && live.get(code);
    if (!l || l.queue[l.index] !== Number(songId)) return;
    io.to(code).emit('notice', `Skipped “${currentSong(code, l)?.title}”: YouTube won't let it play here`);
    l.queue.splice(l.index, 1);
    if (!l.queue.length) { l.index = -1; l.paused = true; }
    else {
      const i = l.index % l.queue.length;
      l.index = -1; // force startAt to treat it as a new song
      startAt(l, i);
    }
    broadcastState(code);
  });

  // ----- Admin-only -----
  socket.on('admin:setRole', async ({ clientId, role } = {}, ack) => {
    if (!isAdmin(socket)) return reply(ack, { ok: false, error: 'Admin only' });
    if (!['dj', 'listener'].includes(role)) return reply(ack, { ok: false, error: 'Bad role' });
    const { code } = socket.data;
    store.setMemberRole(code, clientId, role);
    for (const s of await io.in(code).fetchSockets()) {
      if (s.data.clientId === clientId && s.data.role !== 'admin') {
        s.data.role = role; // RemoteSocket.data is a copy, so update the real socket too
        const real = io.sockets.sockets.get(s.id);
        if (real) real.data.role = role;
        s.emit('me', { clientId, name: s.data.name, role });
      }
    }
    broadcastMembers(code);
    reply(ack, { ok: true });
  });

  socket.on('admin:openControl', ({ value } = {}, ack) => {
    if (!isAdmin(socket)) return reply(ack, { ok: false, error: 'Admin only' });
    store.setOpenControl(socket.data.code, !!value);
    io.to(socket.data.code).emit('openControl', !!value);
    reply(ack, { ok: true });
  });

  socket.on('admin:kick', async ({ clientId } = {}, ack) => {
    if (!isAdmin(socket)) return reply(ack, { ok: false, error: 'Admin only' });
    if (clientId === socket.data.clientId) return reply(ack, { ok: false, error: 'You cannot remove yourself' });
    const { code } = socket.data;
    getLive(code).banned.add(clientId);
    for (const s of await io.in(code).fetchSockets()) {
      if (s.data.clientId === clientId) {
        s.emit('kicked');
        s.disconnect(true);
      }
    }
    broadcastMembers(code);
    reply(ack, { ok: true });
  });

  socket.on('disconnect', () => {
    if (socket.data.code) broadcastMembers(socket.data.code);
  });
});

streamAll();
server.listen(PORT, () => {
  console.log(`SyncRoom server on http://localhost:${PORT}`);
  console.log(`Default library: open /library, password is in data/library-password.txt`);
});
