import { useEffect, useState } from 'react';
import Home from './pages/Home.jsx';
import Room from './pages/Room.jsx';
import LibraryPage from './pages/LibraryPage.jsx';

export function navigate(path) {
  history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

export default function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, []);
  const m = path.match(/^\/room\/(\d{6})\/?$/);
  if (/^\/library\/?$/.test(path)) return <LibraryPage />;
  return m ? <Room key={m[1]} code={m[1]} /> : <Home />;
}
