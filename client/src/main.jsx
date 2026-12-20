import { createRoot } from 'react-dom/client';
import '@fontsource/fraunces/600.css';
import '@fontsource/fredoka/600.css';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/600.css';
import './theme.css';
import './theme.js';
import App from './App.jsx';

createRoot(document.getElementById('root')).render(<App />);
