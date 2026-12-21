import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncroom-test-'));
const PORT = 3977, base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, DATA_DIR: dir, PORT, LIBRARY_PASSWORD: 'hostpw', MIN_FREE_GB: 0 };
let srv;
const tone = (hz, ext) => {
  const f = path.join(dir, `t${hz}.${ext}`);
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=3`, f]);
  return f;
};
const auth = (name, pin) => fetch(`${base}/api/auth`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, pin }) });
const up = async (file, headers, as) => {
  const fd = new FormData();
  fd.append('file', new Blob([fs.readFileSync(file)]), as ?? path.basename(file));
  const r = await fetch(`${base}/api/songs`, { method: 'POST', headers, body: fd });
  return { status: r.status, ...(await r.json()) };
};
const edit = (id, headers, body) => fetch(`${base}/api/songs/${id}`, { method: 'PATCH', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const lib = () => fetch(`${base}/api/library`).then((r) => r.json());

before(async () => {
  srv = spawn('node', ['server/index.js'], { env, stdio: 'inherit' });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${base}/api/library`).catch(() => null)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
});
after(() => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

test('accounts, uploads and ownership', async () => {
  const a = { 'x-user-token': (await (await auth('Asha', '1234')).json()).token };
  const b = { 'x-user-token': (await (await auth('Ben', '9999')).json()).token };
  assert.equal((await auth('asha', '1234')).status, 200, 'same name, other device');
  assert.equal((await auth('ASHA', '0000')).status, 403);
  assert.equal((await auth('123', '1234')).status, 400);

  const mp3 = tone(440, 'mp3');
  assert.equal((await up(mp3, {})).status, 401);
  assert.equal((await up(mp3, { 'x-user-token': 'nope' })).status, 401);
  const s = await up(mp3, a, 'तुम ही हो.mp3');
  assert.equal(s.status, 200);
  assert.deepEqual(await up(mp3, b), { status: 200, id: s.id, duplicate: true });
  const bad = path.join(dir, 'bad.mp3'); fs.writeFileSync(bad, 'not audio');
  assert.equal((await up(bad, a)).status, 400);

  let L = await lib();
  assert.equal(L.songs.length, 1);
  assert.equal(L.songs[0].title, 'तुम ही हो');
  assert.equal(L.songs[0].ownerName, 'Asha');
  assert.ok(!/token|pin|salt/.test(JSON.stringify(L)));

  assert.equal((await edit(s.id, b, { title: 'Hacked' })).status, 403);
  assert.equal((await edit(s.id, a, { title: 'Mine', artist: 'Me' })).status, 200);
  assert.equal((await edit(s.id, { 'x-admin-token': 'hostpw' }, { artist: 'Host' })).status, 200);
  L = await lib();
  assert.deepEqual([L.songs[0].title, L.songs[0].artist], ['Mine', 'Host']);

  const del = (h) => fetch(`${base}/api/songs/${s.id}`, { method: 'DELETE', headers: h });
  assert.equal((await del(b)).status, 403);
  assert.equal((await del(a)).status, 200);
  assert.equal((await lib()).songs.length, 0);
});

test('ogg gets an mp3 copy phones can play', async () => {
  const t = { 'x-user-token': (await (await auth('Ola', '1234')).json()).token };
  const { id } = await up(tone(550, 'ogg'), t);
  const { file } = (await lib()).songs.find((x) => x.id === id);
  let type;
  for (let i = 0; i < 40 && type !== 'audio/mpeg'; i++) {
    await new Promise((r) => setTimeout(r, 100));
    type = (await fetch(`${base}/media/${file}`)).headers.get('content-type');
  }
  assert.equal(type, 'audio/mpeg');
});

test('wrong PINs lock the name, even in parallel', async () => {
  await auth('Lock', '1234');
  const codes = (await Promise.all(Array.from({ length: 8 }, () => auth('Lock', '0000')))).map((r) => r.status);
  assert.equal(codes.filter((c) => c === 403).length, 5);
  assert.equal((await auth('Lock', '1234')).status, 429);
});
