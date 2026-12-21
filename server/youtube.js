// YouTube: resolve a pasted link (no API key needed),
// and a thumbnail proxy so the browser may read thumbnail pixels for "album colours".
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import * as store from './db.js';

const ID_RE = /^[\w-]{11}$/;
const DAY = 24 * 3600 * 1000;

export function parseYoutubeId(input) {
  const s = String(input ?? '').trim();
  if (ID_RE.test(s)) return s;
  try {
    const u = new URL(s);
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    if (host === 'youtu.be') return ID_RE.test(u.pathname.slice(1)) ? u.pathname.slice(1) : null;
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      const v = u.searchParams.get('v');
      if (v && ID_RE.test(v)) return v;
      const m = u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{11})/);
      return m ? m[1] : null;
    }
  } catch { /* not a URL */ }
  return null;
}

const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw Object.assign(new Error('YouTube request failed'), { status: r.status });
  return r.json();
}

const toResult = (id, title, channel, duration) => ({ id, title: decode(title), channel: decode(channel ?? ''), duration });

export async function resolve(id) {
  const cached = store.ytCacheGet(`id:${id}`, DAY * 30);
  if (cached) return cached;
  // oEmbed gives title + channel; the player reports the duration after it loads.
  const o = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`)
    .catch(() => { throw Object.assign(new Error('Video not found or not embeddable'), { status: 404 }); });
  const result = toResult(id, o.title, o.author_name, 0);
  store.ytCacheSet(`id:${id}`, result);
  return result;
}

export function youtubeRouter() {
  const r = express.Router();

  // ?q=<youtube link or id> -> that one video
  r.get('/search', async (req, res) => {
    const id = parseYoutubeId(req.query.q);
    if (!id) return res.status(400).json({ error: 'Paste a YouTube link' });
    try {
      res.json({ results: [await resolve(id)] });
    } catch (e) {
      res.status(e.status === 404 ? 404 : 502).json({ error: e.message });
    }
  });

  // Thumbnail proxy (same-origin, so canvas can read colours). Cached on disk.
  r.get('/thumb/:id', async (req, res) => {
    const { id } = req.params;
    if (!ID_RE.test(id)) return res.sendStatus(404);
    const file = path.join(store.COVERS_DIR, `yt-${id}.jpg`);
    if (!fs.existsSync(file)) {
      try {
        const r2 = await fetch(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`, { signal: AbortSignal.timeout(8000) });
        if (!r2.ok) return res.sendStatus(404);
        fs.writeFileSync(file, Buffer.from(await r2.arrayBuffer()));
      } catch {
        return res.sendStatus(502);
      }
    }
    res.set('Cache-Control', 'public, max-age=2592000, immutable').sendFile(file);
  });

  return r;
}
