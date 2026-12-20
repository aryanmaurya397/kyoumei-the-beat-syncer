import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Server } from 'socket.io';
import * as store from './db.js';
import { libraryRouter } from './upload.js';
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

function broadcastState(code) {
  const l = getLive(code);
  l.version++;
  scheduleAutoNext(code);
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

function startAt(l, index, pos = 0) {
  if (index !== l.index) l.nextSlot = index + 1; // "Add to Up next" inserts here, in order
  l.index = index;
  l.paused = false;
  l.pausedPos = 0;
  l.startedAt = Date.now() - pos * 1000;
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

app.use(
  '/api/rooms/:code',
  libraryRouter((code, { deletedSongId } = {}) => {
    if (code === store.GLOBAL) io.emit('globalLibrary');
    else io.to(code).emit('library', store.getLibrary(code));
    // If the song that was deleted is playing somewhere, skip ahead there.
    for (const [roomCode, l] of live) {
      if (deletedSongId && l.queue[l.index] === deletedSongId && (code === store.GLOBAL || code === roomCode)) {
        advance(roomCode, +1, true);
        broadcastState(roomCode);
      }
    }
  }),
);

// `npm run import` writes to the database from another process. PRAGMA data_version changes
// when that happens, so poll it and tell every client to refetch the default library.
let lastDataVersion = store.dataVersion();
setInterval(() => {
  const v = store.dataVersion();
  if (v !== lastDataVersion) {
    lastDataVersion = v;
    io.emit('globalLibrary');
  }
}, 4000);

app.use('/api/youtube', youtubeRouter());

// Embedded album art, extracted at upload/import time.
app.get('/api/cover/:id', (req, res) => {
  const file = store.coverFile(Number(req.params.id));
  if (!file) return res.sendStatus(404);
  res.set('Cache-Control', 'public, max-age=2592000, immutable').sendFile(path.join(store.COVERS_DIR, file));
});

// Audio files. express.static supports Range requests, which seeking needs.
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
        l.pausedPos = Math.min(positionOf(l), dur);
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
        else l.startedAt = Date.now() - p * 1000;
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

server.listen(PORT, () => {
  console.log(`SyncRoom server on http://localhost:${PORT}`);
  console.log(`Default library: open /library, password is in data/library-password.txt`);
});
