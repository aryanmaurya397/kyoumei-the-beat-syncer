// Small localStorage helpers. crypto.randomUUID is unavailable over plain http on a LAN IP, so ids use Math.random.
export function getClientId() {
  let id = localStorage.getItem('syncroom:clientId');
  if (!id) {
    id = Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    localStorage.setItem('syncroom:clientId', id);
  }
  return id;
}
export const getName = () => localStorage.getItem('syncroom:name') || '';
export const setName = (n) => localStorage.setItem('syncroom:name', n.trim().slice(0, 30));
export const getAdminToken = (code) => localStorage.getItem(`syncroom:admin:${code}`);
export const setAdminToken = (code, t) => localStorage.setItem(`syncroom:admin:${code}`, t);

export const fmt = (sec) => {
  sec = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};

// Cover image for a song: YouTube thumbnail (proxied), embedded album art, or none.
// size 'sm' = 96 px thumbnail for list rows (a few KB), default 480 px for the big disc / backgrounds.
export const coverUrl = (song, size) =>
  !song ? null
    : song.source === 'youtube' ? `/api/youtube/thumb/${song.youtubeId}`
      : song.hasCover ? `/api/cover/${song.id}${size === 'sm' ? '?s=96' : ''}` : null;

// Word search over title + artist ("arijit tum" matches "Tum Hi Ho – Arijit Singh").
export const matches = (q) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (s) => words.every((w) => s.title.toLowerCase().includes(w) || (s.artist ?? '').toLowerCase().includes(w));
};
