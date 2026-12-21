// Light "streaming copies" of songs: 128 kbps MP3, no tags/cover, made in the background with ffmpeg.
// Browsers download ~1–2 MB before a song can start; at 128 kbps that's half the wait of a
// 300 kbps original, which matters a lot for phones on mobile data / through the tunnel.
// Originals are never modified. If ffmpeg is missing, everything still works with the originals.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as store from './db.js';

export const STREAM_DIR = path.join(store.UPLOADS_DIR, 'stream');
fs.mkdirSync(STREAM_DIR, { recursive: true });

const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
const KBPS = 128;
const queue = [];
const queued = new Set();
let running = 0;

export const streamPath = (file) => path.join(STREAM_DIR, path.parse(file).name + '.mp3');
export const hasStream = (file) => fs.existsSync(streamPath(file));

// Already light enough? (e.g. a 128 kbps upload) then keep serving the original.
function worthIt(file, duration) {
  if (!/\.(mp3|m4a|aac)$/i.test(file)) return true; // iPhones can't play some of the others
  try {
    const kbps = (fs.statSync(path.join(store.UPLOADS_DIR, file)).size * 8) / 1000 / duration;
    return kbps > KBPS * 1.3;
  } catch {
    return false;
  }
}

export function ensureStream(file, duration) {
  if (!HAS_FFMPEG || !file || queued.has(file) || hasStream(file) || !worthIt(file, duration)) return;
  queued.add(file);
  queue.push(file);
  pump();
}

function pump() {
  while (running < 2 && queue.length) {
    const file = queue.shift();
    const out = streamPath(file);
    const tmp = out + '.part';
    running++;
    const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-i', path.join(store.UPLOADS_DIR, file),
      '-map', '0:a:0', '-map_metadata', '-1', '-id3v2_version', '0', '-write_xing', '1',
      '-c:a', 'libmp3lame', '-b:a', `${KBPS}k`, '-f', 'mp3', tmp], { stdio: 'ignore' });
    ff.on('close', (code) => {
      running--;
      queued.delete(file);
      if (code === 0) fs.renameSync(tmp, out);
      else fs.rm(tmp, () => {});
      pump();
    });
  }
}

// On startup: make copies for every file song that doesn't have one yet (runs in the background).
export function streamAll() {
  if (!HAS_FFMPEG) return console.log('ffmpeg not found: serving original files');
  const rows = store.db.prepare(`SELECT file, duration FROM songs WHERE source = 'file' AND duration > 0`).all();
  for (const r of rows) ensureStream(r.file, r.duration);
  if (queue.length) console.log(`Making ${queue.length + running} light streaming cop${queue.length + running === 1 ? 'y' : 'ies'} in the background…`);
}

export const removeStream = (file) => file && fs.rm(streamPath(file), () => {});
