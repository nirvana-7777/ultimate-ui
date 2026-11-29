import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// `vite build --mode android` builds the Capacitor app: relative asset paths, own output folder.
export default defineConfig(({ command, mode }) => ({
  base: command === 'build' ? (mode === 'android' ? './' : '/static/dist/') : '/',
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:7779', changeOrigin: true },
      '/config': { target: 'http://localhost:7779', changeOrigin: true },
    },
  },
  build: {
    outDir: process.env.VITE_OUT_DIR
      ? path.resolve(process.env.VITE_OUT_DIR)
      : mode === 'android'
      ? path.resolve(__dirname, 'dist-android')
      : path.resolve(__dirname, '../src/static/dist'),
    emptyOutDir: true,
    copyPublicDir: false,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        // The Flask template loads the entry as index.js?v=<hash>. A lazy chunk
        // that imports ./index.js (no query) would make the browser evaluate
        // the entry a SECOND time (different URL = different module), which
        // mounts a second app into #root and wipes the first one. Keep the
        // shared CommonJS helpers out of the entry so lazy chunks (shaka)
        // never import it.
        manualChunks(id) {
          if (id.includes('commonjsHelpers') || id.includes('\0vite/')) return 'shared';
        },
        entryFileNames: 'assets/index.js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: (info) =>
          info.name && info.name.endsWith('.css')
            ? 'assets/index.css'
            : 'assets/[name]-[hash][extname]',
      },
    },
  },
}));
