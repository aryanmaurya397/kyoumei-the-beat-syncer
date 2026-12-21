// Bulk-import a music folder into the default library (playable in every room).
//
//   npm run import -- ~/Music/SyncRoomSongs
//
// - Every audio file anywhere under the folder becomes a default song.
// - Each subfolder becomes a default playlist with the songs inside it (nested folders count
//   towards their top-level folder). Files directly in the folder go in no playlist.
// - Safe to re-run: files already imported are skipped, so you can just add more and run again.
// - Files are hard-linked when possible (no extra disk space), otherwise copied.
//
//   npm run import -- --from-room 123456   moves that room's uploads into the default library.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as store from './db.js';
import { AUDIO_EXT, probe } from './upload.js';
import { hashFile } from './songs.js';

const args = process.argv.slice(2);

if (args[0] === '--covers') {
  // Backfill album art for songs added before covers were saved.
  const rows = store.db.prepare(`SELECT id, file FROM songs WHERE source = 'file' AND cover IS NULL`).all();
  const set = store.db.prepare('UPDATE songs SET cover = ? WHERE id = ?');
  let found = 0;
  for (const r of rows) {
    try {
      const info = await probe(path.join(store.UPLOADS_DIR, r.file), r.file);
      if (info.cover) { set.run(info.cover, r.id); found++; }
    } catch { /* unreadable file: skip */ }
  }
  console.log(`Checked ${rows.length} song(s), found cover art in ${found}.`);
  process.exit(0);
}

if (args[0] === '--from-room') {
  const code = args[1];
  if (!/^\d{6}$/.test(code ?? '')) {
    console.error('Usage: npm run import -- --from-room <6-digit code>');
    process.exit(1);
  }
  console.log(`Moved ${store.moveRoomSongsToGlobal(code)} song(s) from room ${code} into the default library.`);
  process.exit(0);
}

const root = args[0] && path.resolve(args[0].replace(/^~(?=$|\/)/, process.env.HOME));
if (!root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
  console.error('Usage: npm run import -- <music folder>');
  process.exit(1);
}

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).toLowerCase())) yield p;
  }
}

function placeFile(src) {
  const name = crypto.randomBytes(12).toString('hex') + path.extname(src).toLowerCase();
  const dest = path.join(store.UPLOADS_DIR, name);
  try {
    fs.linkSync(src, dest);
  } catch {
    fs.copyFileSync(src, dest);
  }
  return name;
}

const files = [...walk(root)];
console.log(`Found ${files.length} audio file(s) in ${root}`);

const playlistIds = new Map();
let added = 0, skipped = 0, failed = 0, n = 0;

for (const src of files) {
  n++;
  const rel = path.relative(root, src);
  const folder = rel.includes(path.sep) ? rel.split(path.sep)[0] : null;
  let songId = store.importedSongId(src);

  if (songId && store.getSong(store.GLOBAL, songId)) {
    skipped++;
  } else {
    try {
      const hash = await hashFile(src);
      songId = store.songByHash(hash)?.id;
      if (songId) skipped++;
      else {
        const info = await probe(src, path.basename(src));
        songId = store.addSong(store.GLOBAL, { ...info, file: placeFile(src), hash });
        added++;
      }
      store.markImported(src, songId);
    } catch (e) {
      failed++;
      console.warn(`  skip ${rel}: ${e.message}`);
      continue;
    }
  }

  if (folder) {
    let pl = playlistIds.get(folder) ?? store.findPlaylistByName(store.GLOBAL, folder);
    if (!pl) pl = store.createPlaylist(store.GLOBAL, folder);
    playlistIds.set(folder, pl);
    store.appendToPlaylist(pl, songId);
  }
  if (n % 50 === 0 || n === files.length) process.stdout.write(`\r  ${n}/${files.length}  added ${added}  already there ${skipped}  failed ${failed}`);
}

console.log(`\nDone. ${added} added, ${skipped} already imported, ${failed} failed, ${playlistIds.size} playlist(s).`);
console.log('Open rooms pick up the new songs within a few seconds.');
