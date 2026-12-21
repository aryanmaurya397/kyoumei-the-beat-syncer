// One-time move: every room's uploaded songs go into the shared library, identical files are merged.
//   node server/consolidate.js                  move + merge (safe to run again)
//   node server/consolidate.js --owner <name>   also give songs without an owner to that account
// Stop the server first. Duplicate files are moved to data/duplicates-backup, not deleted.
import fs from 'node:fs';
import path from 'node:path';
import * as store from './db.js';
import { hashFile } from './songs.js';
import { streamPath } from './stream.js';

const { db } = store;
const i = process.argv.indexOf('--owner');
const owner = i > 0 ? store.userByName(process.argv[i + 1] ?? '') : null;
if (i > 0 && !owner) { console.error('No account with that name. Create it on the site first.'); process.exit(1); }

const dataDir = path.dirname(store.UPLOADS_DIR);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = path.join(dataDir, `syncroom.full-backup-${stamp}.db`);
db.prepare('VACUUM INTO ?').run(backup);
console.log(`Backup: ${backup}`);

const rows = db.prepare(`SELECT id, file, hash, cover FROM songs WHERE source = 'file' ORDER BY id`).all();
for (const s of rows) s.hash ??= await hashFile(path.join(store.UPLOADS_DIR, s.file)); // throws if a file is missing: nothing changed yet

const keep = new Map(), dups = [];
db.exec('BEGIN');
try {
  for (const s of rows) {
    const first = keep.get(s.hash);
    if (first) {
      db.prepare('UPDATE OR IGNORE playlist_songs SET song_id = ? WHERE song_id = ?').run(first.id, s.id);
      db.prepare('UPDATE imports SET song_id = ? WHERE song_id = ?').run(first.id, s.id);
      db.prepare('DELETE FROM songs WHERE id = ?').run(s.id);
      dups.push(s);
    } else {
      keep.set(s.hash, s);
      db.prepare(`UPDATE songs SET room_code = 'global', hash = ? WHERE id = ?`).run(s.hash, s.id);
    }
  }
  if (owner) db.prepare(`UPDATE songs SET owner_id = ? WHERE owner_id IS NULL AND room_code = 'global'`).run(owner.id);
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
}

const bin = path.join(dataDir, 'duplicates-backup');
if (dups.length) fs.mkdirSync(bin, { recursive: true });
const stash = (p, name) => fs.existsSync(p) && fs.renameSync(p, path.join(bin, name));
for (const s of dups) {
  stash(path.join(store.UPLOADS_DIR, s.file), s.file);
  stash(streamPath(s.file), `stream-${path.basename(streamPath(s.file))}`);
  if (s.cover) stash(path.join(store.COVERS_DIR, s.cover), s.cover);
}
console.log(`${keep.size} song(s) in the shared library, ${dups.length} duplicate(s) merged.${owner ? ` Owner: ${owner.name}` : ''}`);
