import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.DATA_DIR || path.resolve(import.meta.dirname, '../data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'syncroom.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY,
    admin_token TEXT NOT NULL,
    open_control INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS members (
    room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'listener',
    PRIMARY KEY (room_code, client_id)
  );
  CREATE TABLE IF NOT EXISTS songs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    title TEXT NOT NULL,
    artist TEXT,
    file TEXT NOT NULL,
    duration REAL NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    name TEXT NOT NULL,
    accent INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS playlist_songs (
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    pos INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, song_id)
  );
`);

const q = {
  room: db.prepare('SELECT * FROM rooms WHERE code = ?'),
  insertRoom: db.prepare('INSERT INTO rooms (code, admin_token, created_at) VALUES (?, ?, ?)'),
  setOpen: db.prepare('UPDATE rooms SET open_control = ? WHERE code = ?'),
  member: db.prepare('SELECT * FROM members WHERE room_code = ? AND client_id = ?'),
  upsertMember: db.prepare(`INSERT INTO members (room_code, client_id, name, role) VALUES (?, ?, ?, ?)
    ON CONFLICT(room_code, client_id) DO UPDATE SET name = excluded.name`),
  setRole: db.prepare('UPDATE members SET role = ? WHERE room_code = ? AND client_id = ?'),
  songs: db.prepare('SELECT id, title, artist, file, duration FROM songs WHERE room_code = ? ORDER BY id'),
  song: db.prepare('SELECT id, title, artist, file, duration FROM songs WHERE room_code = ? AND id = ?'),
  insertSong: db.prepare('INSERT INTO songs (room_code, title, artist, file, duration, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  deleteSong: db.prepare('DELETE FROM songs WHERE room_code = ? AND id = ?'),
  playlists: db.prepare('SELECT id, name, accent FROM playlists WHERE room_code = ? ORDER BY id'),
  playlist: db.prepare('SELECT id, name, accent FROM playlists WHERE room_code = ? AND id = ?'),
  playlistSongIds: db.prepare('SELECT song_id FROM playlist_songs WHERE playlist_id = ? ORDER BY pos'),
  insertPlaylist: db.prepare('INSERT INTO playlists (room_code, name, accent) VALUES (?, ?, ?)'),
  renamePlaylist: db.prepare('UPDATE playlists SET name = ? WHERE room_code = ? AND id = ?'),
  deletePlaylist: db.prepare('DELETE FROM playlists WHERE room_code = ? AND id = ?'),
  clearPlaylist: db.prepare('DELETE FROM playlist_songs WHERE playlist_id = ?'),
  addToPlaylist: db.prepare('INSERT INTO playlist_songs (playlist_id, song_id, pos) VALUES (?, ?, ?)'),
};

export const getRoom = (code) => q.room.get(code);
export const createRoom = (code, token) => q.insertRoom.run(code, token, Date.now());
export const setOpenControl = (code, open) => q.setOpen.run(open ? 1 : 0, code);

export const getMember = (code, clientId) => q.member.get(code, clientId);
export const upsertMember = (code, clientId, name) => q.upsertMember.run(code, clientId, name, 'listener');
export const setMemberRole = (code, clientId, role) => q.setRole.run(role, code, clientId);

export const getSong = (code, id) => q.song.get(code, id);
export const listSongs = (code) => q.songs.all(code);
export const addSong = (code, { title, artist, file, duration }) =>
  Number(q.insertSong.run(code, title, artist ?? null, file, duration, Date.now()).lastInsertRowid);
export const deleteSong = (code, id) => q.deleteSong.run(code, id).changes > 0;

export const playlistSongIds = (playlistId) => q.playlistSongIds.all(playlistId).map((r) => r.song_id);
export const getPlaylist = (code, id) => q.playlist.get(code, id);
export const createPlaylist = (code, name) => {
  const accent = q.playlists.all(code).length % 5;
  return Number(q.insertPlaylist.run(code, name, accent).lastInsertRowid);
};
export const deletePlaylist = (code, id) => q.deletePlaylist.run(code, id).changes > 0;
export function updatePlaylist(code, id, { name, songIds }) {
  if (!getPlaylist(code, id)) return false;
  db.exec('BEGIN');
  try {
    if (typeof name === 'string') q.renamePlaylist.run(name, code, id);
    if (Array.isArray(songIds)) {
      q.clearPlaylist.run(id);
      const valid = new Set(listSongs(code).map((s) => s.id));
      [...new Set(songIds)].filter((s) => valid.has(s)).forEach((s, i) => q.addToPlaylist.run(id, s, i));
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return true;
}

export function getLibrary(code) {
  return {
    songs: listSongs(code),
    playlists: q.playlists.all(code).map((p) => ({ ...p, songIds: playlistSongIds(p.id) })),
  };
}
