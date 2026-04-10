import { defineConfig } from 'vite';

// When building for GitHub Pages, VITE_BASE=/OSM3D/ is injected by the workflow
const base = process.env.VITE_BASE || '/';

export default defineConfig({
  base,
  server: {
    port: 5173,
    open: false,
  },
  build: {
    target: 'es2020',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
  optimizeDeps: {
    include: ['three'],
  },
});
