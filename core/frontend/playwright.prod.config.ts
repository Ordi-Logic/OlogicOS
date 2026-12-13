// E2E « production » : le backend sert lui-même le build (CSP stricte, une seule origine), sans serveur Vite.
import { defineConfig, devices } from '@playwright/test';

const port = 3102;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/prod.spec.ts',
  workers: 1, timeout: 60_000, expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${port}`, locale: 'fr-FR', trace: 'retain-on-failure', viewport: { width: 1440, height: 900 } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: 'npx vite build && node e2e/server.mjs',
    url: `http://127.0.0.1:${port}/api/health`,
    env: { E2E_BACKEND_PORT: String(port), E2E_REAL_MODULES: '1' },
    reuseExistingServer: false, timeout: 120_000,
  },
});
