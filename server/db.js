import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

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
  CREATE TABLE IF NOT EXISTS imports (
    src TEXT PRIMARY KEY,
    song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE
  );
`);

// v3 migration: YouTube songs and cover art.
{
  const cols = db.prepare('PRAGMA table_info(songs)').all().map((c) => c.name);
  if (!cols.includes('source')) db.exec(`ALTER TABLE songs ADD COLUMN source TEXT NOT NULL DEFAULT 'file'`);
  if (!cols.includes('youtube_id')) db.exec('ALTER TABLE songs ADD COLUMN youtube_id TEXT');
  if (!cols.includes('cover')) db.exec('ALTER TABLE songs ADD COLUMN cover TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS songs_youtube ON songs(room_code, youtube_id) WHERE youtube_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS yt_cache (q TEXT PRIMARY KEY, results TEXT NOT NULL, at INTEGER NOT NULL);`);
}
// v4 migration: accounts (name + PIN) and song ownership.
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE, -- lowercased by JS: SQLite's NOCASE only covers ASCII
    pin_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
`);
{
  const cols = db.prepare('PRAGMA table_info(songs)').all().map((c) => c.name);
  if (!cols.includes('owner_id')) db.exec('ALTER TABLE songs ADD COLUMN owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
  if (!cols.includes('hash')) db.exec('ALTER TABLE songs ADD COLUMN hash TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS songs_hash ON songs(hash)');
}
export const COVERS_DIR = path.join(UPLOADS_DIR, 'covers');
fs.mkdirSync(COVERS_DIR, { recursive: true });

// The default library is a pseudo-room with code 'global' (never joinable: room codes are 6 digits).
// Its admin token is the library password.
export const GLOBAL = 'global';
const PASSWORD_FILE = path.join(DATA_DIR, 'library-password.txt');
{
  const row = db.prepare('SELECT admin_token FROM rooms WHERE code = ?').get(GLOBAL);
  const wanted = process.env.LIBRARY_PASSWORD;
  if (!row) {
    const pw = wanted || crypto.randomBytes(6).toString('hex');
    db.prepare('INSERT INTO rooms (code, admin_token, created_at) VALUES (?, ?, ?)').run(GLOBAL, pw, Date.now());
  } else if (wanted && wanted !== row.admin_token) {
    db.prepare('UPDATE rooms SET admin_token = ? WHERE code = ?').run(wanted, GLOBAL);
  }
  const pw = db.prepare('SELECT admin_token FROM rooms WHERE code = ?').get(GLOBAL).admin_token;
  fs.writeFileSync(PASSWORD_FILE, pw + '\n', { mode: 0o600 });
}
export const libraryPassword = () => db.prepare('SELECT admin_token FROM rooms WHERE code = ?').get(GLOBAL).admin_token;

const q = {
  room: db.prepare('SELECT * FROM rooms WHERE code = ?'),
  insertRoom: db.prepare('INSERT INTO rooms (code, admin_token, created_at) VALUES (?, ?, ?)'),
  setOpen: db.prepare('UPDATE rooms SET open_control = ? WHERE code = ?'),
  member: db.prepare('SELECT * FROM members WHERE room_code = ? AND client_id = ?'),
  upsertMember: db.prepare(`INSERT INTO members (room_code, client_id, name, role) VALUES (?, ?, ?, ?)
    ON CONFLICT(room_code, client_id) DO UPDATE SET name = excluded.name`),
  setRole: db.prepare('UPDATE members SET role = ? WHERE room_code = ? AND client_id = ?'),
  songs: db.prepare(`SELECT id, title, artist, file, duration, source, youtube_id AS youtubeId, cover IS NOT NULL AS hasCover, owner_id AS ownerId, (SELECT name FROM users WHERE users.id = owner_id) AS ownerName, room_code = 'global' AS global FROM songs WHERE room_code = ? ORDER BY id`),
  globalSongs: db.prepare(`SELECT id, title, artist, file, duration, source, youtube_id AS youtubeId, cover IS NOT NULL AS hasCover, owner_id AS ownerId, (SELECT name FROM users WHERE users.id = owner_id) AS ownerName, 1 AS global FROM songs WHERE room_code = 'global' ORDER BY artist COLLATE NOCASE, title COLLATE NOCASE`),
  // A room can play its own songs and every default song.
  song: db.prepare(`SELECT id, title, artist, file, duration, source, youtube_id AS youtubeId, cover IS NOT NULL AS hasCover, owner_id AS ownerId, (SELECT name FROM users WHERE users.id = owner_id) AS ownerName, room_code = 'global' AS global FROM songs WHERE room_code IN (?, 'global') AND id = ?`),
  insertSong: db.prepare('INSERT INTO songs (room_code, title, artist, file, duration, cover, hash, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  ytSong: db.prepare(`SELECT id FROM songs WHERE room_code = ? AND youtube_id = ?`),
  insertYt: db.prepare(`INSERT INTO songs (room_code, title, artist, file, duration, source, youtube_id, created_at) VALUES (?, ?, ?, '', ?, 'youtube', ?, ?)`),
  setDuration: db.prepare('UPDATE songs SET duration = ? WHERE id = ? AND duration = 0'),
  coverFile: db.prepare('SELECT cover FROM songs WHERE id = ?'),
  deleteSong: db.prepare('DELETE FROM songs WHERE room_code = ? AND id = ?'),
  playlists: db.prepare(`SELECT id, name, accent, room_code = 'global' AS global FROM playlists WHERE room_code = ? ORDER BY name COLLATE NOCASE`),
  playlist: db.prepare(`SELECT id, name, accent, room_code = 'global' AS global FROM playlists WHERE room_code IN (?, 'global') AND id = ?`),
  ownPlaylist: db.prepare('SELECT id FROM playlists WHERE room_code = ? AND id = ?'),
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

const nameKey = (name) => name.trim().toLowerCase();
export const userByName = (name) => db.prepare('SELECT * FROM users WHERE name_key = ?').get(nameKey(name));
export const createUser = (name, pinHash, salt) => {
  const id = db.prepare('INSERT INTO users (name, name_key, pin_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(name, nameKey(name), pinHash, salt, Date.now()).lastInsertRowid;
  return { id: Number(id), name };
};
export const createSession = (tokenHash, userId) =>
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)').run(tokenHash, userId, Date.now());
export const userByToken = (tokenHash) =>
  db.prepare('SELECT u.id, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').get(tokenHash);
export const songByHash = (hash) => db.prepare(`SELECT id FROM songs WHERE hash = ? AND room_code = 'global'`).get(hash);
export const updateSong = (id, title, artist) => db.prepare('UPDATE songs SET title = ?, artist = ? WHERE id = ?').run(title, artist, id);

export const getMember = (code, clientId) => q.member.get(code, clientId);
export const upsertMember = (code, clientId, name) => q.upsertMember.run(code, clientId, name, 'listener');
export const setMemberRole = (code, clientId, role) => q.setRole.run(role, code, clientId);

const bool = (r) => r && { ...r, global: !!r.global, ...('hasCover' in r ? { hasCover: !!r.hasCover } : {}) };
export const getSong = (code, id) => bool(q.song.get(code, id));
export const listSongs = (code) => q.songs.all(code).map(bool);
// Everything a room can play: its own uploads first, then the default library.
export const playableSongIds = (code) =>
  [...q.songs.all(code), ...(code === GLOBAL ? [] : q.globalSongs.all())].map((s) => s.id);
export const addSong = (code, { title, artist, file, duration, cover, hash, ownerId }) =>
  Number(q.insertSong.run(code, title, artist ?? null, file, duration, cover ?? null, hash ?? null, ownerId ?? null, Date.now()).lastInsertRowid);
export const coverFile = (id) => q.coverFile.get(id)?.cover;

// A YouTube video becomes a normal song row (source='youtube'), so queues and playlists just work.
// A room reuses a default-library copy of the same video if one exists.
export function upsertYoutubeSong(code, { id, title, channel, duration }) {
  const existing = (code !== GLOBAL && q.ytSong.get(GLOBAL, id)) || q.ytSong.get(code, id);
  if (existing) return existing.id;
  return Number(q.insertYt.run(code, String(title).slice(0, 200), channel ? String(channel).slice(0, 200) : null,
    Number(duration) || 0, id, Date.now()).lastInsertRowid);
}
// YouTube links pasted without an API key have no duration until a client reports it.
export const setSongDuration = (id, duration) => q.setDuration.run(duration, id).changes > 0;
export const ytCacheGet = (key, maxAgeMs) => {
  const r = db.prepare('SELECT results, at FROM yt_cache WHERE q = ?').get(key);
  return r && Date.now() - r.at < maxAgeMs ? JSON.parse(r.results) : null;
};
export const ytCacheSet = (key, results) =>
  db.prepare('INSERT OR REPLACE INTO yt_cache (q, results, at) VALUES (?, ?, ?)').run(key, JSON.stringify(results), Date.now());
export const deleteSong = (code, id) => q.deleteSong.run(code, id).changes > 0;

export const playlistSongIds = (playlistId) => q.playlistSongIds.all(playlistId).map((r) => r.song_id);
export const getPlaylist = (code, id) => bool(q.playlist.get(code, id));
export const createPlaylist = (code, name) => {
  const accent = q.playlists.all(code).length % 5;
  return Number(q.insertPlaylist.run(code, name, accent).lastInsertRowid);
};
export const deletePlaylist = (code, id) => q.deletePlaylist.run(code, id).changes > 0;
export function updatePlaylist(code, id, { name, songIds }) {
  if (!q.ownPlaylist.get(code, id)) return false; // a room can't edit default playlists
  db.exec('BEGIN');
  try {
    if (typeof name === 'string') q.renamePlaylist.run(name, code, id);
    if (Array.isArray(songIds)) {
      q.clearPlaylist.run(id);
      const valid = new Set(playableSongIds(code));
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
    songs: code === GLOBAL ? q.globalSongs.all().map(bool) : listSongs(code),
    playlists: q.playlists.all(code).map((p) => ({ ...bool(p), songIds: playlistSongIds(p.id) })),
  };
}

// Bulk import bookkeeping (server/import.js), so re-running an import skips files already added.
export const importedSongId = (src) => db.prepare('SELECT song_id FROM imports WHERE src = ?').get(src)?.song_id;
export const markImported = (src, songId) => db.prepare('INSERT OR REPLACE INTO imports (src, song_id) VALUES (?, ?)').run(src, songId);
export const findPlaylistByName = (code, name) =>
  db.prepare('SELECT id FROM playlists WHERE room_code = ? AND name = ?').get(code, name)?.id;
export const appendToPlaylist = (playlistId, songId) => {
  const pos = db.prepare('SELECT COALESCE(MAX(pos), -1) + 1 AS p FROM playlist_songs WHERE playlist_id = ?').get(playlistId).p;
  db.prepare('INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id, pos) VALUES (?, ?, ?)').run(playlistId, songId, pos);
};
export const moveRoomSongsToGlobal = (code) =>
  db.prepare(`UPDATE songs SET room_code = 'global' WHERE room_code = ?`).run(code).changes;
export const dataVersion = () => db.prepare('PRAGMA data_version').get().data_version;
