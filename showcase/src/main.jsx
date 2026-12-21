import { createRoot } from 'react-dom/client';
import '@fontsource/fraunces/600.css';
import '@fontsource/fredoka/600.css';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/600.css';
import '../../client/src/theme.css';
import './showcase.css';
import '../../client/src/theme.js';
import App from './App.jsx';

createRoot(document.getElementById('root')).render(<App />);
