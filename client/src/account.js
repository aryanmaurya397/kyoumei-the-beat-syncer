// The signed-in uploader (name + PIN) and the upload queue. Both live outside React so an
// upload keeps going when you switch tabs or move between the home page and a room.
import { useSyncExternalStore } from 'react';
import { getAdminToken } from './identity.js';

const KEY = 'syncroom:user';
const subs = new Set();
const emit = () => subs.forEach((f) => f());
const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };

let user = null; // { id, name, token }
try { user = JSON.parse(localStorage.getItem(KEY)); } catch { /* corrupted: sign in again */ }
const setUser = (u) => {
  user = u;
  if (u) localStorage.setItem(KEY, JSON.stringify(u));
  else localStorage.removeItem(KEY);
  emit();
};
export const useUser = () => useSyncExternalStore(subscribe, () => user);
export const signOut = () => setUser(null);

export const authHeaders = () => {
  const host = getAdminToken('global'); // the library password, if this device has it
  return { ...(user ? { 'x-user-token': user.token } : {}), ...(host ? { 'x-admin-token': host } : {}) };
};

async function send(method, path, body) {
  const r = await fetch(`/api${path}`, {
    method,
    headers: { ...authHeaders(), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error('Could not reach the server'); });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) setUser(null);
  if (!r.ok) throw new Error(d.error || 'Request failed');
  return d;
}
export const signIn = async (name, pin) => {
  const d = await send('POST', '/auth', { name, pin });
  setUser({ ...d.user, token: d.token });
};
export const editSong = (id, body) => send('PATCH', `/songs/${id}`, body);
export const deleteSong = (id) => send('DELETE', `/songs/${id}`);

// ---------- Upload queue: one file per request, so one bad file or a dropped signal costs one song ----------
let items = []; // { key, file, name, state: wait|up|ok|dup|fail, pct, error }
let running = false;
let nextKey = 1;
const patch = (key, p) => { items = items.map((i) => (i.key === key ? { ...i, ...p } : i)); emit(); };
export const useUploads = () => useSyncExternalStore(subscribe, () => items);
export const clearUploads = () => { items = items.filter((i) => i.state === 'wait' || i.state === 'up'); emit(); };
export const retryUploads = () => {
  items = items.map((i) => (i.state === 'fail' ? { ...i, state: 'wait', pct: 0 } : i));
  emit();
  run();
};
export function addUploads(fileList) {
  const files = [...fileList].filter((f) => /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm)$/i.test(f.name));
  items = [...items.filter((i) => i.state !== 'ok' && i.state !== 'dup'),
    ...files.map((file) => ({ key: nextKey++, file, name: file.name, state: 'wait', pct: 0 }))];
  emit();
  run();
  return files.length;
}

const sendFile = (item) => new Promise((resolve, reject) => {
  const fd = new FormData();
  fd.append('file', item.file);
  const x = new XMLHttpRequest();
  x.open('POST', '/api/songs');
  for (const [k, v] of Object.entries(authHeaders())) x.setRequestHeader(k, v);
  x.upload.onprogress = (e) => patch(item.key, { pct: Math.round((e.loaded / e.total) * 100) });
  x.onload = () => {
    let d = {};
    try { d = JSON.parse(x.responseText); } catch { /* not JSON */ }
    if (x.status === 401) setUser(null);
    if (x.status === 200) resolve(d);
    else reject(new Error(d.error || 'Upload failed'));
  };
  x.onerror = () => reject(new Error('Connection lost'));
  x.send(fd);
});

async function run() {
  if (running) return;
  running = true;
  for (let it; (it = items.find((i) => i.state === 'wait'));) {
    patch(it.key, { state: 'up' });
    try {
      const d = await sendFile(it);
      patch(it.key, { state: d.duplicate ? 'dup' : 'ok', pct: 100, file: null });
    } catch (e) {
      patch(it.key, { state: 'fail', error: e.message });
    }
  }
  running = false;
}
