import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backend = process.env.FOCUSFLOW_API || 'http://127.0.0.1:4000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': backend,
      '/uploads': backend,
      '/demo-media': backend,
      '/health': backend,
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 900 },
});
