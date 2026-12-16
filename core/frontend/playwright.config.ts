import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const backend = 3100;
const front = 5199;
const fixtures = fileURLToPath(new URL('./e2e/fixtures/modules', import.meta.url));

export default defineConfig({
  testDir: './e2e',
  testMatch: ['**/desktop.spec.ts', '**/desktops.spec.ts', '**/pocket.spec.ts', '**/vault.spec.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${front}`, locale: 'fr-FR', trace: 'retain-on-failure', viewport: { width: 1440, height: 900 } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    { command: 'node e2e/server.mjs', url: `http://127.0.0.1:${backend}/api/health`, env: { E2E_BACKEND_PORT: String(backend) }, reuseExistingServer: false, timeout: 60_000 },
    {
      command: `npx vite --port ${front} --strictPort --host 127.0.0.1`,
      url: `http://127.0.0.1:${front}`,
      env: { OLOGICOS_MODULES_DIR: fixtures, BACKEND_URL: `http://127.0.0.1:${backend}` },
      reuseExistingServer: false, timeout: 60_000,
    },
  ],
});
