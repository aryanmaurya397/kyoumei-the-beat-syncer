import { useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { getTheme, PALETTES, setTheme, subscribeTheme } from '../theme.js';

export const useTheme = () => useSyncExternalStore(subscribeTheme, getTheme);

const MODES = [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark'], ['black', 'Black']];
const AUTO_STEPS = [0, 5, 10, 30];
const VIZ_STEPS = ['auto', 'dither', 'circle', 'bars'];

// Gear button + Minima Control-style panel. Settings are per device.
export default function SettingsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="gear ghost" aria-label="Theme settings" title="Theme" onClick={() => setOpen(true)}>⚙</button>
      {open && createPortal(<Panel onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function Panel({ onClose }) {
  const t = useTheme();
  const s = t.settings;
  const next = (arr, v) => arr[(arr.indexOf(v) + 1) % arr.length];

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings" role="dialog" aria-label="Theme" onClick={(e) => e.stopPropagation()}>
        <div className="row spread">
          <strong style={{ fontFamily: 'var(--serif)', fontSize: '1.2rem' }}>Theme</strong>
          <button className="small ghost" onClick={onClose}>Done</button>
        </div>

        <h3>Mode</h3>
        <div className="seg">
          {MODES.map(([id, label]) => (
            <button key={id} className={s.mode === id ? 'on' : ''} onClick={() => setTheme({ mode: id })}>{label}</button>
          ))}
        </div>

        <h3>Quick</h3>
        <div className="tiles">
          <button className={`tile ${s.album ? 'on' : ''}`} onClick={() => setTheme({ album: !s.album })}>
            <span>Album colours</span>
            <small>{s.album ? (t.album ? 'on · from this song' : 'on · no cover yet') : 'off'}</small>
          </button>
          <button className={`tile ${s.autoMinutes ? 'on' : ''}`} onClick={() => setTheme({ autoMinutes: next(AUTO_STEPS, s.autoMinutes) })}>
            <span>Auto change</span>
            <small>{s.autoMinutes ? `every ${s.autoMinutes} min` : 'off'}</small>
          </button>
          <button className="tile on" onClick={() => setTheme({ viz: next(VIZ_STEPS, s.viz) })}>
            <span>Visualizer</span>
            <small>{s.viz}</small>
          </button>
          <div className="tile" style={{ border: '1px solid var(--line)' }}>
            <span>Now</span>
            <small>{t.paletteName} · {t.mode}</small>
          </div>
        </div>

        {['Minima', 'Resources'].map((group) => (
          <div key={group}>
            <h3>{group === 'Minima' ? 'Minima palettes' : 'Your palettes'}</h3>
            <div className="swatches">
              {PALETTES.filter((p) => p.group === group).map((p) => {
                const base = t.dark ? p.dark : p.light;
                const on = !t.album && s.palette === p.id;
                return (
                  <button key={p.id} className={`swatch ${on ? 'on' : ''}`} title={p.name}
                    // Picking a palette turns album colours off, so the choice is visible right away.
                    onClick={() => setTheme({ palette: p.id, album: false })}>
                    <span style={{ background: base.bg }} />
                    <span style={{ background: t.dark ? p.accentDark ?? p.accent : p.accent }} />
                    {p.c.slice(0, 2).map((c) => <span key={c} style={{ background: c }} />)}
                    <span className="swatch-label">{p.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
