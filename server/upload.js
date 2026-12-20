import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import * as store from './db.js';

const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav', '.flac', '.webm']);

const upload = multer({
  storage: multer.diskStorage({
    destination: store.UPLOADS_DIR,
    filename: (_req, file, cb) =>
      cb(null, crypto.randomBytes(12).toString('hex') + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 60 * 1024 * 1024, files: 100 },
  fileFilter: (_req, file, cb) => cb(null, AUDIO_EXT.has(path.extname(file.originalname).toLowerCase())),
});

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
        const meta = await parseFile(f.path, { duration: true });
        const duration = meta.format.duration;
        if (!duration || !isFinite(duration)) throw new Error('could not read duration');
        const title = meta.common.title || path.parse(f.originalname).name;
        const id = store.addSong(code, { title, artist: meta.common.artist, file: f.filename, duration });
        added.push(id);
      } catch (e) {
        fs.rm(f.path, () => {});
        failed.push({ name: f.originalname, error: e.message });
      }
    }
    if (added.length) onLibraryChange(code);
    res.json({ added, failed });
  });

  r.delete('/songs/:id', (req, res) => {
    const { code } = req.params;
    const song = store.getSong(code, Number(req.params.id));
    if (!song) return res.status(404).json({ error: 'Song not found' });
    store.deleteSong(code, song.id);
    fs.rm(path.join(store.UPLOADS_DIR, song.file), () => {});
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
