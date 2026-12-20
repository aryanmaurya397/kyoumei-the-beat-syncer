import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import * as store from './db.js';
import { parseYoutubeId, resolve } from './youtube.js';
import { removeStream } from './stream.js';

export const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav', '.flac', '.webm']);

const upload = multer({
  storage: multer.diskStorage({
    destination: store.UPLOADS_DIR,
    filename: (_req, file, cb) =>
      cb(null, crypto.randomBytes(12).toString('hex') + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 60 * 1024 * 1024, files: 100 },
  fileFilter: (_req, file, cb) => cb(null, AUDIO_EXT.has(path.extname(file.originalname).toLowerCase())),
});

// Read title/artist/duration from an audio file. Throws if it isn't playable audio.
export async function probe(filePath, originalName) {
  const meta = await parseFile(filePath, { duration: true });
  const duration = meta.format.duration;
  if (!duration || !isFinite(duration)) throw new Error('could not read duration');
  return {
    title: (meta.common.title || path.parse(originalName).name).slice(0, 200),
    artist: meta.common.artist?.slice(0, 200),
    duration,
    cover: saveCover(meta.common.picture?.[0]),
  };
}

// Save embedded album art (used for the cover display and the "album colours" theme).
function saveCover(pic) {
  if (!pic?.data?.length || pic.data.length > 5 * 1024 * 1024) return undefined;
  const ext = /png/i.test(pic.format) ? '.png' : /webp/i.test(pic.format) ? '.webp' : '.jpg';
  const name = crypto.randomBytes(10).toString('hex') + ext;
  fs.writeFileSync(path.join(store.COVERS_DIR, name), pic.data);
  return name;
}

// Library (songs + playlists) routes. Every write needs the room's admin token.
export function libraryRouter(onLibraryChange) {
  const r = express.Router({ mergeParams: true });

  r.use((req, res, next) => {
    const room = store.getRoom(req.params.code);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (req.get('x-admin-token') !== room.admin_token) return res.status(403).json({ error: 'Admin only' });
    next();
  });

  r.post('/songs', upload.array('files'), async (req, res) => {
    const { code } = req.params;
    const added = [];
    const failed = [];
    for (const f of req.files ?? []) {
      try {
        const info = await probe(f.path, f.originalname);
        const id = store.addSong(code, { ...info, file: f.filename });
        added.push(id);
      } catch (e) {
        fs.rm(f.path, () => {});
        failed.push({ name: f.originalname, error: e.message });
      }
    }
    if (added.length) onLibraryChange(code);
    res.json({ added, failed });
  });

  // Add a YouTube video as a song (so it can go into playlists). Body: { youtube: "<link or id>" }
  r.post('/youtube', async (req, res) => {
    const id = parseYoutubeId(req.body?.youtube);
    if (!id) return res.status(400).json({ error: 'Not a YouTube link' });
    try {
      const songId = store.upsertYoutubeSong(req.params.code, await resolve(id));
      onLibraryChange(req.params.code);
      res.json({ id: songId });
    } catch (e) {
      res.status(e.status === 404 ? 404 : 502).json({ error: e.message });
    }
  });

  r.delete('/songs/:id', (req, res) => {
    const { code } = req.params;
    const song = store.getSong(code, Number(req.params.id));
    // Rooms can see default songs, but only the library itself may delete them.
    if (!song || song.global !== (code === store.GLOBAL)) return res.status(404).json({ error: 'Song not found' });
    const cover = store.coverFile(song.id);
    store.deleteSong(code, song.id);
    if (song.file) { fs.rm(path.join(store.UPLOADS_DIR, path.basename(song.file)), () => {}); removeStream(song.file); }
    if (cover) fs.rm(path.join(store.COVERS_DIR, path.basename(cover)), () => {});
    onLibraryChange(code, { deletedSongId: song.id });
    res.json({ ok: true });
  });

  r.post('/playlists', (req, res) => {
    const name = String(req.body?.name ?? '').trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: 'Name required' });
    const id = store.createPlaylist(req.params.code, name);
    if (Array.isArray(req.body.songIds)) store.updatePlaylist(req.params.code, id, { songIds: req.body.songIds });
    onLibraryChange(req.params.code);
    res.json({ id });
  });

  r.patch('/playlists/:id', (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 60) : undefined;
    const songIds = Array.isArray(req.body?.songIds) ? req.body.songIds.map(Number) : undefined;
    if (!store.updatePlaylist(req.params.code, Number(req.params.id), { name, songIds }))
      return res.status(404).json({ error: 'Playlist not found' });
    onLibraryChange(req.params.code);
    res.json({ ok: true });
  });

  r.delete('/playlists/:id', (req, res) => {
    if (!store.deletePlaylist(req.params.code, Number(req.params.id)))
      return res.status(404).json({ error: 'Playlist not found' });
    onLibraryChange(req.params.code);
    res.json({ ok: true });
  });

  return r;
}
