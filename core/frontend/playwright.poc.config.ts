// E2E de la phase 7 : modules RÉELS du dépôt (ping-monitor, system-health), backend à dépôts en mémoire.
import { defineConfig, devices } from '@playwright/test';

const backend = 3101;
const front = 5198;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/{poc,admin,performance,server-oob,adguard-home,ssh-bastion,home-assistant,opnsense,opnsense-nginx,file-manager,file-editor,web-server}.spec.ts',
  fullyParallel: false, workers: 1,
  retries: 1, // absorbe les plantages ponctuels de Chromium (« Target crashed ») sur machine à mémoire limitée
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${front}`, locale: 'fr-FR', trace: 'retain-on-failure', viewport: { width: 1440, height: 900 } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    { command: 'node e2e/server.mjs', url: `http://127.0.0.1:${backend}/api/health`, env: { E2E_BACKEND_PORT: String(backend), E2E_REAL_MODULES: '1', E2E_FAKE_DB: '1' }, reuseExistingServer: false, timeout: 60_000 },
    { command: `npx vite --port ${front} --strictPort --host 127.0.0.1`, url: `http://127.0.0.1:${front}`, env: { BACKEND_URL: `http://127.0.0.1:${backend}` }, reuseExistingServer: false, timeout: 60_000 },
  ],
});
