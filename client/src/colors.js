// Colour helpers + album-art colour extraction (Minima's "imageColors", done in the browser).

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgbToHex = ([r, g, b]) => '#' + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');

export function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
export function hslToHex([h, s, l]) {
  h = ((h % 360) + 360) % 360; s = clamp(s); l = clamp(l);
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return rgbToHex([f(0) * 255, f(8) * 255, f(4) * 255]);
}

const lin = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const luminance = (hex) => { const [r, g, b] = hexToRgb(hex); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); };
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
export const mix = (a, b, t) => { const A = hexToRgb(a), B = hexToRgb(b); return rgbToHex(A.map((v, i) => v + (B[i] - v) * t)); };

// Move lightness away from `bg` until `hsl` reaches `min` contrast against it.
export function readable(hsl, bg, min) {
  const darkBg = luminance(bg) < 0.2;
  let [h, s, l] = hsl;
  for (let i = 0; i < 40 && contrast(hslToHex([h, s, l]), bg) < min; i++) l = clamp(l + (darkBg ? 0.025 : -0.025));
  return hslToHex([h, s, l]);
}
// Text colour that sits on top of a filled accent button.
export const inkOn = (bg) => (contrast(bg, '#13203b') >= contrast(bg, '#ffffff') ? '#13203b' : '#ffffff');

// ---------- album art -> a few representative colours ----------
const cache = new Map();

export function extractColors(url) {
  if (cache.has(url)) return cache.get(url);
  const p = new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const N = 48, c = document.createElement('canvas');
        c.width = c.height = N;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, N, N);
        const px = g.getImageData(0, 0, N, N).data;
        // 12 hue buckets for colourful pixels + 1 bucket for greys.
        const buckets = Array.from({ length: 13 }, () => ({ n: 0, r: 0, g: 0, b: 0, s: 0 }));
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 128) continue;
          const rgb = [px[i], px[i + 1], px[i + 2]];
          const [h, s, l] = rgbToHsl(rgb);
          const k = s < 0.18 || l < 0.08 || l > 0.94 ? 12 : Math.floor(h / 30) % 12;
          const bk = buckets[k];
          bk.n++; bk.r += rgb[0]; bk.g += rgb[1]; bk.b += rgb[2]; bk.s += s;
        }
        const avg = (bk) => rgbToHsl([bk.r / bk.n, bk.g / bk.n, bk.b / bk.n]);
        const used = buckets.map((bk, i) => ({ ...bk, i })).filter((bk) => bk.n > 0);
        const dominant = avg(used.sort((a, b) => b.n - a.n)[0]);
        const colourful = used.filter((bk) => bk.i < 12 && bk.n > N * N * 0.01);
        // Vibrant = common AND saturated.
        colourful.sort((a, b) => b.n * (b.s / b.n) ** 2 - a.n * (a.s / a.n) ** 2);
        const vibrant = colourful[0] ? avg(colourful[0]) : [dominant[0], 0.55, 0.55];
        const others = colourful.slice(1, 5).map(avg);
        resolve({ dominant, vibrant, others });
      } catch (e) {
        reject(e);
      }
    };
    img.onerror = reject;
    img.src = url;
  });
  cache.set(url, p);
  p.catch(() => cache.delete(url));
  return p;
}
