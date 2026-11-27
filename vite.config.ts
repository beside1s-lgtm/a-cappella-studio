import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        // Large libraries in their own cacheable chunks.
        manualChunks: { vexflow: ['vexflow'], tone: ['tone'] },
      },
    },
  },
});
