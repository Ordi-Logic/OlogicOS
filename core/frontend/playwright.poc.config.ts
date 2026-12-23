// E2E de la phase 7 : modules RÉELS du dépôt (ping-monitor, system-health), backend à dépôts en mémoire.
import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Specs qui exigent un module d'une édition optionnelle (sous-module git) : ignorées s'il n'est pas là.
const NEEDS: Record<string, string> = {
  poc: 'modules-homelab/ping-monitor', admin: 'modules-homelab/ping-monitor', 'adguard-home': 'modules-homelab/adguard-home',
  'home-assistant': 'modules-homelab/home-assistant', opnsense: 'modules-homelab/opnsense', 'opnsense-nginx': 'modules-homelab/opnsense',
  'web-server': 'modules-homelab/web-server', 'server-oob': 'modules-pro/server-oob', 'ssh-bastion': 'modules-pro/ssh-bastion',
};
const absent = Object.entries(NEEDS).filter(([, m]) => !existsSync(fileURLToPath(new URL(`../../${m}/module.json`, import.meta.url)))).map(([spec]) => `**/${spec}.spec.ts`);

const backend = 3101;
const front = 5198;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/{poc,admin,performance,server-oob,adguard-home,ssh-bastion,home-assistant,opnsense,opnsense-nginx,file-manager,file-editor,web-server}.spec.ts',
  testIgnore: absent,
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
