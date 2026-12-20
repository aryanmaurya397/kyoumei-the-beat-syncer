// Theme engine, modelled on the Minima shell (~/.config/quickshell/minima/Theme.qml):
// mode (light / dark / black / auto), named palettes, album-art colours, auto change.
// Everything ends up as CSS variables on <html>; CSS transitions make colour changes glide (400 ms).
import { contrast, extractColors, hslToHex, inkOn, mix, readable } from './colors.js';

const NAVY = '#13203b', CREAM = '#f3f3e6';

// light/dark: base surfaces per mode. accent: buttons, progress, glow. c: four supporting colours.
export const PALETTES = [
  // --- Minima (from Theme.qml) ---
  { id: 'pillars', layout: 'pillars', name: 'Pillars', group: 'Minima', accent: '#ff5a14', c: ['#0a7cc8', '#a6a3ff', '#ffd876', '#37608f'],
    light: { bg: CREAM, card: '#ffffff', ink: NAVY }, dark: { bg: '#13203b', card: '#1b2c50', ink: CREAM } },
  { id: 'orb', layout: 'orb', name: 'Orb', group: 'Minima', accent: '#ff3b2f', c: ['#a6a3ff', '#ffa815', '#0a7cc8', '#37608f'],
    light: { bg: '#f9e1d1', card: '#fff3ea', ink: NAVY }, dark: { bg: '#0c2530', card: '#123543', ink: CREAM } },
  { id: 'sky', layout: 'pillars', name: 'Sky', group: 'Minima', accent: '#ff3b2f', c: ['#37608f', '#ffd876', '#a6a3ff', '#0a7cc8'],
    light: { bg: '#bcd6f2', card: '#e3eefa', ink: NAVY }, dark: { bg: '#13203b', card: '#1d3157', ink: '#e3eefa' } },
  { id: 'sun', layout: 'sun', name: 'Sun', group: 'Minima', accent: NAVY, accentDark: '#ff5a14', c: ['#a6a3ff', '#ffd876', '#0a7cc8', CREAM],
    light: { bg: '#ff5a14', card: '#ff7a3e', ink: NAVY }, dark: { bg: '#1c1714', card: '#2a221d', ink: CREAM } },
  { id: 'blocks', layout: 'blocks', name: 'Blocks', group: 'Minima', accent: '#f26b5b', c: ['#3a8ee0', '#6b7550', '#ecd39a', '#f2846e'],
    light: { bg: '#f7f0e3', card: '#fffaf1', ink: NAVY }, dark: { bg: '#1c1714', card: '#2a221d', ink: '#f7f0e3' } },
  { id: 'system', layout: 'stripes', name: 'System', group: 'Minima', accent: '#ff5a14', c: ['#285e66', '#ffd876', '#9ccbb8', '#a6a3ff'],
    light: { bg: '#eef2f7', card: '#ffffff', ink: NAVY }, dark: { bg: '#1c1714', card: '#29211c', ink: '#eef2f7' } },
  // --- ~/resources palettes ---
  { id: 'midnight', layout: 'circles', name: 'Midnight Amber', group: 'Resources', accent: '#D97706', c: ['#5BC0DE', '#8B7CC7', '#3E5A3F', '#A88462'],
    light: { bg: '#f6efe4', card: '#fffaf2', ink: '#0B132B' }, dark: { bg: '#0B132B', card: '#1C2541', ink: '#F4D6B0' } },
  { id: 'dusk', layout: 'orb', name: 'Purple Dusk', group: 'Resources', accent: '#5A3B8C', accentDark: '#8B7CC7', c: ['#C9C2E3', '#2A1E4D', '#8B7CC7', '#3A3A52'],
    light: { bg: '#eeeaf7', card: '#faf8ff', ink: '#0E0B1D' }, dark: { bg: '#0E0B1D', card: '#2A1E4D', ink: '#C9C2E3' } },
  { id: 'forest', layout: 'pillars', name: 'Forest', group: 'Resources', accent: '#3E5A3F', accentDark: '#9cb68f', c: ['#6B7F67', '#C7CBB8', '#1E3A2E', '#3D4337'],
    light: { bg: '#eef0e6', card: '#fafbf5', ink: '#0F1F17' }, dark: { bg: '#0F1F17', card: '#1E3A2E', ink: '#C7CBB8' } },
  { id: 'coffee', layout: 'blocks', name: 'Coffee', group: 'Resources', accent: '#6B4A2E', accentDark: '#A88462', c: ['#D5C4AE', '#3A2418', '#A88462', '#4A4A46'],
    light: { bg: '#f4ece1', card: '#fffaf3', ink: '#1A120E' }, dark: { bg: '#1A120E', card: '#3A2418', ink: '#D5C4AE' } },
  { id: 'plum', layout: 'circles', name: 'Plum Coral', group: 'Resources', accent: '#D6598F', accentDark: '#FF6B6B', c: ['#7A2E6F', '#F4D7D4', '#D6598F', '#3B1B4F'],
    light: { bg: '#fbeeee', card: '#fff8f7', ink: '#1A0F2E' }, dark: { bg: '#1A0F2E', card: '#3B1B4F', ink: '#F4D7D4' } },
];

const DEFAULTS = { mode: 'auto', palette: 'midnight', album: true, autoMinutes: 0, viz: 'auto' };
const KEY = 'syncroom:theme';

let settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
let albumPalette = null;
let albumUrl = null;
const listeners = new Set();
let snapshot = { settings, album: false, dark: true };

export const getTheme = () => snapshot;
export const subscribeTheme = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function setTheme(patch) {
  settings = { ...settings, ...patch };
  localStorage.setItem(KEY, JSON.stringify(settings));
  apply();
}

function resolvedMode() {
  if (settings.mode !== 'auto') return settings.mode;
  const h = new Date().getHours();
  // Like Minima's nightDark: dark at night, otherwise follow the device.
  return h >= 19 || h < 7 || matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// Album art -> a full palette (both modes), contrast-checked.
function albumToPalette({ dominant, vibrant, others }) {
  const [h, s] = dominant;
  const sat = Math.min(s, 0.45);
  const lightBg = hslToHex([h, sat * 0.6, 0.93]);
  const darkBg = hslToHex([h, sat, 0.09]);
  const accentHsl = [vibrant[0], Math.max(vibrant[1], 0.55), vibrant[2]];
  // Always 4 supporting colours, even for near-monochrome covers.
  const support = [...others, [h + 180, 0.5, 0.6], [h + 40, 0.5, 0.6], [h - 40, 0.5, 0.6], [h + 90, 0.5, 0.6]].slice(0, 4);
  return {
    id: 'album', layout: 'orb', name: 'Album', light: { bg: lightBg, card: hslToHex([h, sat * 0.5, 0.97]), ink: hslToHex([h, 0.5, 0.13]) },
    dark: { bg: darkBg, card: hslToHex([h, sat, 0.15]), ink: hslToHex([h, 0.3, 0.92]) },
    accent: readable([accentHsl[0], accentHsl[1], Math.min(accentHsl[2], 0.5)], lightBg, 3),
    accentDark: readable([accentHsl[0], accentHsl[1], Math.max(accentHsl[2], 0.55)], darkBg, 3.5),
    c: support.map((x) => hslToHex([x[0], Math.max(x[1], 0.4), 0.58])),
  };
}

export async function setAlbumImage(url) {
  albumUrl = url;
  if (!url) { albumPalette = null; apply(); return; }
  try {
    const ex = await extractColors(url);
    if (albumUrl !== url) return; // song changed meanwhile
    albumPalette = albumToPalette(ex);
  } catch {
    albumPalette = null;
  }
  apply();
}

// The full set of CSS variables for one mode of the current palette (or album colours).
// Exported so a component can preview another mode (the Day/Night before-after hero).
export function themeVars(mode) {
  const useAlbum = settings.album && albumPalette;
  const p = useAlbum ? albumPalette : PALETTES.find((x) => x.id === settings.palette) ?? PALETTES[0];
  const dark = mode !== 'light';
  const base = mode === 'light' ? p.light : mode === 'black' ? { bg: '#000000', card: '#0d0d0d', ink: p.dark.ink } : p.dark;
  let accent = dark ? p.accentDark ?? p.accent : p.accent;
  if (contrast(accent, base.bg) < 2.2) accent = dark ? mix(accent, '#ffffff', 0.35) : mix(accent, '#000000', 0.35);
  const vars = {
    '--bg': base.bg,
    '--card': base.card,
    '--text': base.ink,
    '--muted': mix(base.ink, base.bg, 0.4),
    '--line': mix(base.ink, base.card, 0.78),
    '--primary': accent,
    '--primary-ink': inkOn(accent),
    '--live': p.c[0],
    '--admin': p.c[1],
    '--dj': p.c[2],
    '--dj-text': inkOn(p.c[2]),
    '--admin-text': inkOn(p.c[1]),
    '--upload': dark ? mix(p.c[3], '#ffffff', 0.25) : mix(p.c[3], '#000000', 0.2),
    '--upload-bg': mix(p.c[3], base.bg, 0.85),
    '--error': dark ? '#ff6b6b' : '#d62f2f',
    '--pl-0': accent, '--pl-1': p.c[0], '--pl-2': p.c[1], '--pl-3': p.c[2], '--pl-4': p.c[3],
  };
  return { vars, p, dark, useAlbum: !!useAlbum, bg: base.bg };
}

function apply() {
  const mode = resolvedMode();
  const { vars, p, dark, useAlbum, bg } = themeVars(mode);
  const root = document.documentElement;
  for (const [k, val] of Object.entries(vars)) root.style.setProperty(k, val);
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.dataset.mode = mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);

  snapshot = { settings, album: useAlbum, dark, mode, paletteName: p.name, layout: p.layout, seed: PALETTES.indexOf(p) + 1 };
  listeners.forEach((fn) => fn());
}

// Auto mode follows the clock; auto change rotates palettes every N minutes (Minima's autoChange).
let lastRotate = Date.now();
setInterval(() => {
  if (settings.autoMinutes > 0 && Date.now() - lastRotate >= settings.autoMinutes * 60000) {
    lastRotate = Date.now();
    const i = PALETTES.findIndex((x) => x.id === settings.palette);
    setTheme({ palette: PALETTES[(i + 1) % PALETTES.length].id });
  } else if (settings.mode === 'auto') apply();
}, 30000);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => settings.mode === 'auto' && apply());

apply();
