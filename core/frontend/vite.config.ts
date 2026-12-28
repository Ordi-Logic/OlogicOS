import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { ologicosPwa } from './src/pwa/swPlugin.ts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:3000';

export default defineConfig({
  plugins: [react(), tailwindcss(), ologicosPwa()],
  resolve: {
    alias: {
      // API stable que les modules peuvent importer depuis le cœur (jamais l'inverse).
      '@ologicos/sdk': here('./src/sdk/index.ts'),
      // Dossiers de modules découverts à la compilation, un par édition. OLOGICOS_MODULES_DIR (tests E2E) remplace
      // @modules et neutralise les autres racines (dossier inexistant → aucun module).
      '@modules': process.env.OLOGICOS_MODULES_DIR ?? here('../../modules'),
      '@modules-homelab': process.env.OLOGICOS_MODULES_DIR ? here('./e2e/.no-modules') : here('../../modules-homelab'),
      '@modules-pro': process.env.OLOGICOS_MODULES_DIR ? here('./e2e/.no-modules') : here('../../modules-pro'),
      '@modules-enterprise': process.env.OLOGICOS_MODULES_DIR ? here('./e2e/.no-modules') : here('../../modules-enterprise'),
    },
  },
  server: {
    port: Number(process.env.PORT ?? 5173),
    fs: { allow: [here('../..')] },
    proxy: {
      '/api': { target: backend, changeOrigin: false },
      '/socket.io': { target: backend, ws: true },
      // Endpoints SSO (fournisseur OpenID Connect et forward-auth).
      '/oauth': { target: backend },
      '/.well-known': { target: backend },
      '/_ologicos': { target: backend },
    },
  },
  build: { chunkSizeWarningLimit: 700 },
  test: { environment: 'jsdom', setupFiles: ['./src/test-setup.ts'], globals: true, css: false, include: ['src/**/*.test.{ts,tsx}', '../../modules*/*/ui/**/*.test.{ts,tsx}'] },
});
