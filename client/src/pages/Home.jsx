import { useState } from 'react';
import { navigate } from '../App.jsx';
import { getName, setName, setAdminToken } from '../identity.js';
import SettingsButton from '../components/Settings.jsx';

export default function Home() {
  const [name, setNameState] = useState(getName());
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const needName = () => {
    if (!name.trim()) {
      setError('Enter your name first');
      return true;
    }
    setName(name);
    return false;
  };

  async function create() {
    if (needName()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/rooms', { method: 'POST' });
      const room = await res.json();
      setAdminToken(room.code, room.adminToken);
      navigate(`/room/${room.code}`);
    } catch {
      setError('Could not reach the server');
    } finally {
      setBusy(false);
    }
  }

  async function join(e) {
    e.preventDefault();
    if (needName()) return;
    if (!/^\d{6}$/.test(code)) return setError('Room codes are 6 digits');
    setBusy(true);
    const res = await fetch(`/api/rooms/${code}`).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError('No room with that code');
    navigate(`/room/${code}`);
  }

  return (
    <div className="home">
      <div className="corner"><SettingsButton /></div>
      <div className="stack" style={{ width: 'min(400px, 100%)' }}>
        <div className="logo">SyncRoom</div>
        <p className="muted" style={{ textAlign: 'center', marginTop: 0 }}>
          One room, every device, the same second of the song.
        </p>
        <div className="card stack">
          <input placeholder="Your name" value={name} maxLength={30} onChange={(e) => setNameState(e.target.value)} />
          <button className="primary" onClick={create} disabled={busy}>Create a room</button>
        </div>
        <form className="card stack" onSubmit={join}>
          <input
            className="code-input"
            inputMode="numeric"
            placeholder="000000"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <button type="submit" disabled={busy || code.length !== 6}>Join room</button>
        </form>
        {error && <div className="error" style={{ textAlign: 'center' }}>{error}</div>}
      </div>
    </div>
  );
}
