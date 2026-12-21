import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Static showcase page. It borrows components from ../client but never talks to the Kyoumei server.
export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ['react', 'react-dom'] },
  server: { fs: { allow: ['..'] } },
});
