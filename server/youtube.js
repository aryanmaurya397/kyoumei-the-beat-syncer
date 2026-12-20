// YouTube: search (needs YOUTUBE_API_KEY), resolve a pasted link (works without a key),
// and a thumbnail proxy so the browser may read thumbnail pixels for "album colours".
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import * as store from './db.js';

const KEY = process.env.YOUTUBE_API_KEY || '';
const API = 'https://www.googleapis.com/youtube/v3';
const ID_RE = /^[\w-]{11}$/;
const DAY = 24 * 3600 * 1000;

export const youtubeEnabled = () => !!KEY;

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

// "PT1H3M45S" -> 3825
export const isoDuration = (iso) => {
  const m = String(iso).match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
};

const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    const reason = body?.error?.errors?.[0]?.reason;
    throw Object.assign(new Error(reason === 'quotaExceeded' ? 'YouTube search limit reached for today' : 'YouTube request failed'), { status: r.status });
  }
  return r.json();
}

async function details(ids) {
  if (!KEY || !ids.length) return new Map();
  const d = await getJson(`${API}/videos?part=contentDetails,snippet,status&id=${ids.join(',')}&key=${KEY}`);
  return new Map(d.items.map((v) => [v.id, v]));
}

const toResult = (id, title, channel, duration) => ({ id, title: decode(title), channel: decode(channel ?? ''), duration });

async function search(q) {
  const cached = store.ytCacheGet(q, DAY);
  if (cached) return cached;
  const s = await getJson(`${API}/search?part=snippet&type=video&videoEmbeddable=true&maxResults=15&q=${encodeURIComponent(q)}&key=${KEY}`);
  const ids = s.items.map((i) => i.id.videoId).filter(Boolean);
  const info = await details(ids);
  const results = ids
    .map((id) => {
      const v = info.get(id);
      if (!v || v.status?.embeddable === false) return null;
      const duration = isoDuration(v.contentDetails.duration);
      if (!duration) return null; // live streams
      return toResult(id, v.snippet.title, v.snippet.channelTitle, duration);
    })
    .filter(Boolean);
  store.ytCacheSet(q, results);
  return results;
}

export async function resolve(id) {
  const cached = store.ytCacheGet(`id:${id}`, DAY * 30);
  if (cached) return cached;
  let result;
  if (KEY) {
    const v = (await details([id])).get(id);
    if (!v) throw Object.assign(new Error('Video not found'), { status: 404 });
    result = toResult(id, v.snippet.title, v.snippet.channelTitle, isoDuration(v.contentDetails.duration));
  } else {
    // No key: oEmbed gives title + channel; the player reports the duration after it loads.
    const o = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`)
      .catch(() => { throw Object.assign(new Error('Video not found or not embeddable'), { status: 404 }); });
    result = toResult(id, o.title, o.author_name, 0);
  }
  store.ytCacheSet(`id:${id}`, result);
  return result;
}

// Very small per-IP limiter: protects the daily API quota.
const hits = new Map();
function limited(ip, max = 40, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  const h = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  h.push(now);
  hits.set(ip, h);
  return h.length > max;
}

export function youtubeRouter() {
  const r = express.Router();

  r.get('/status', (_req, res) => res.json({ search: !!KEY }));

  // ?q=words  -> search (needs key)    ?q=<youtube link or id> -> that one video (no key needed)
  r.get('/search', async (req, res) => {
    const q = String(req.query.q ?? '').trim().slice(0, 120);
    if (!q) return res.json({ results: [] });
    try {
      const linkId = parseYoutubeId(q);
      if (linkId) return res.json({ results: [await resolve(linkId)] });
      if (!KEY) return res.status(503).json({ error: 'YouTube search needs an API key. You can still paste a YouTube link.' });
      if (limited(req.ip)) return res.status(429).json({ error: 'Too many searches, try again in a few minutes' });
      res.json({ results: await search(q.toLowerCase()) });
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
