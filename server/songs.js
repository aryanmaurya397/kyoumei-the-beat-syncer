// Accounts (name + PIN) and the shared song library: anyone signed in can add songs,
// only the uploader (or the library password) can edit or delete them.
import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import * as store from './db.js';
import { AUDIO_EXT, probe, uploadStorage } from './upload.js';
import { removeStream } from './stream.js';

const scrypt = promisify(crypto.scrypt);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const MIN_FREE_BYTES = Number(process.env.MIN_FREE_GB ?? 10) * 1024 ** 3; // stop accepting uploads before the disk fills up

export async function hashFile(file) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: 60 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, AUDIO_EXT.has(path.extname(file.originalname).toLowerCase())),
}).single('file');

// 5 wrong PINs lock that name for 10 minutes. Counted before the slow hash, so parallel guesses count too.
const LOCK_MS = 10 * 60 * 1000;
const attempts = new Map(); // lowercased name -> { n, until }

export function songsRouter(onChange) {
  const r = express.Router();

  r.post('/auth', async (req, res) => {
    const name = String(req.body?.name ?? '').trim().replace(/\s+/g, ' ');
    const pin = String(req.body?.pin ?? '');
    if (!/\p{L}/u.test(name) || name.length > 30) return res.status(400).json({ error: 'Use a name with letters in it (up to 30)' });
    if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: 'The PIN is 4 to 8 digits' });

    const key = name.toLowerCase();
    let user = store.userByName(name);
    if (user) {
      let a = attempts.get(key);
      if (!a || a.until < Date.now()) attempts.set(key, a = { n: 0, until: Date.now() + LOCK_MS });
      if (++a.n > 5) return res.status(429).json({ error: 'Too many wrong PINs. Try again in 10 minutes.' });
      const got = await scrypt(pin, user.salt, 32);
      if (!crypto.timingSafeEqual(got, Buffer.from(user.pin_hash, 'hex'))) {
        return res.status(403).json({ error: 'That name is taken and the PIN doesn’t match' });
      }
      attempts.delete(key);
    } else {
      const salt = crypto.randomBytes(16).toString('hex');
      const pinHash = (await scrypt(pin, salt, 32)).toString('hex');
      try {
        user = store.createUser(name, pinHash, salt);
      } catch {
        return res.status(409).json({ error: 'That name was just taken, try another' });
      }
    }
    const token = crypto.randomBytes(24).toString('hex');
    store.createSession(sha(token), user.id);
    res.json({ token, user: { id: user.id, name: user.name } });
  });

  // Who is asking: a signed-in user, the library password, or both.
  const auth = (req, res, next) => {
    const token = req.get('x-user-token');
    req.user = token ? store.userByToken(sha(token)) : undefined;
    req.isHost = req.get('x-admin-token') === store.libraryPassword();
    if (!req.user && !req.isHost) return res.status(401).json({ error: 'Sign in first' });
    next();
  };

  r.get('/me', auth, (req, res) => res.json({ user: req.user ?? null }));

  const space = async (_req, res, next) => {
    const s = await fs.promises.statfs(store.UPLOADS_DIR);
    if (s.bavail * s.bsize < MIN_FREE_BYTES) return res.status(507).json({ error: 'The server’s disk is almost full' });
    next();
  };
  const receive = (req, res, next) => upload(req, res, (e) => {
    if (!e) return next();
    res.status(400).json({ error: e.code === 'LIMIT_FILE_SIZE' ? 'Bigger than 60 MB' : 'Upload failed' });
  });

  r.post('/songs', auth, space, receive, async (req, res) => {
    const f = req.file;
    if (!f) return res.status(400).json({ error: 'Not an audio file' });
    const drop = () => fs.rm(f.path, () => {});
    try {
      const hash = await hashFile(f.path);
      const dup = store.songByHash(hash);
      if (dup) { drop(); return res.json({ id: dup.id, duplicate: true }); }
      const info = await probe(f.path, Buffer.from(f.originalname, 'latin1').toString('utf8'));
      const again = store.songByHash(hash); // the same file may have finished uploading meanwhile
      if (again) { drop(); removeCover(info.cover); return res.json({ id: again.id, duplicate: true }); }
      const id = store.addSong(store.GLOBAL, { ...info, file: f.filename, hash, ownerId: req.user?.id });
      onChange(store.GLOBAL);
      res.json({ id });
    } catch {
      drop();
      res.status(400).json({ error: 'Could not read this as audio' });
    }
  });

  const removeCover = (cover) => cover && fs.rm(path.join(store.COVERS_DIR, path.basename(cover)), () => {});

  const mine = (req, res, next) => {
    const song = store.getSong(store.GLOBAL, Number(req.params.id));
    if (!song) return res.status(404).json({ error: 'Song not found' });
    if (!req.isHost && song.ownerId !== req.user.id) return res.status(403).json({ error: 'Only the person who uploaded this song can change it' });
    req.song = song;
    next();
  };

  r.patch('/songs/:id', auth, mine, (req, res) => {
    const title = String(req.body?.title ?? req.song.title).trim().slice(0, 200);
    const artist = String(req.body?.artist ?? req.song.artist ?? '').trim().slice(0, 200);
    if (!title) return res.status(400).json({ error: 'A song needs a title' });
    store.updateSong(req.song.id, title, artist || null);
    onChange(store.GLOBAL, { editedSongId: req.song.id });
    res.json({ ok: true });
  });

  r.delete('/songs/:id', auth, mine, (req, res) => {
    const { song } = req;
    const cover = store.coverFile(song.id);
    store.deleteSong(store.GLOBAL, song.id);
    if (song.file) { fs.rm(path.join(store.UPLOADS_DIR, path.basename(song.file)), () => {}); removeStream(song.file); }
    removeCover(cover);
    onChange(store.GLOBAL, { deletedSongId: song.id });
    res.json({ ok: true });
  });

  return r;
}
