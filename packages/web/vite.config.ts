import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { precompress } from './precompress';

export default defineConfig({
  plugins: [react(), tailwindcss(), precompress()],
  // Monaco is its own chunk, loaded on first use (lib/monaco-lazy.ts).
  build: { chunkSizeWarningLimit: 4000 },
  // Pre-bundle Monaco at dev-server start instead of on the first page load.
  optimizeDeps: { include: ['monaco-editor', '@monaco-editor/react'] },
  server: {
    host: '127.0.0.1',
    // changeOrigin must stay false: the server's Origin check compares Origin with Host.
    proxy: {
      '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false },
      '/ws': { target: 'ws://127.0.0.1:3000', ws: true, changeOrigin: false },
    },
  },
});
