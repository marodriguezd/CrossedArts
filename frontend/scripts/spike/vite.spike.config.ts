import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Config SOLO del spike (scripts/spike): raíz en el frontend real para que el
// alias @ y el CSS de la app sean los de producción, pero con la página del
// spike como única entrada y su propio outDir. La build de la app no la usa.

const spikeDir = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(spikeDir, '../..');

export default defineConfig({
  root: frontendRoot,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(frontendRoot, 'src')
    }
  },
  build: {
    outDir: path.resolve(spikeDir, 'dist-spike'),
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(spikeDir, 'index.html')
    }
  },
  preview: {
    host: '127.0.0.1',
    port: 4174,
    strictPort: true
  }
});
