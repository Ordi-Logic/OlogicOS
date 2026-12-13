import fs from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { openApp, launcherHas } from './helpers';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BACKEND = 'http://127.0.0.1:3101';
const PASSWORD = 'e2e-password-1';
const shot = (page: Page, name: string) => page.screenshot({ path: `e2e/screens/${name}.png` });

async function login(page: Page, email: string) {
  await page.goto('/');
  await page.getByLabel(/Adresse e-mail|Email address/).fill(email);
  await page.getByLabel(/Mot de passe|Password/).fill(PASSWORD);
  await page.getByRole('button', { name: /Se connecter|Sign in/ }).click();
  await expect(page.getByTestId('desktop')).toBeVisible();
}

async function mcpTools(key: string): Promise<string[]> {
  const c = new Client({ name: 'e2e', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  try { return (await c.listTools()).tools.map((t) => t.name); } finally { await c.close(); }
}

test('clés MCP : création (clé montrée une seule fois), usage, révocation', async ({ page }) => {
  await login(page, 'admin@example.com');
  await openApp(page, 'mcpkeys');
  const win = page.getByTestId('window-mcpkeys');
  await expect(win.getByText(/Aucune clé dédiée/)).toBeVisible();

  await win.getByRole('button', { name: 'Nouvelle clé' }).click();
  const dlg = page.getByRole('dialog').last();
  await dlg.getByLabel(/Nom \(ex/).fill('Claude Desktop');
  await dlg.getByLabel(/Tous les modules/).uncheck();
  await dlg.getByLabel('Surveillance réseau').check();
  await expect(dlg.getByLabel(/Lecture seule/)).toBeChecked(); // sûr par défaut
  await dlg.getByLabel(/Lecture seule/).uncheck();
  await expect(dlg.getByRole('alert')).toContainText('audité');
  await dlg.getByLabel(/Lecture seule/).check();
  await dlg.getByRole('button', { name: 'Créer la clé' }).click();

  const shown = page.getByRole('dialog').last();
  await expect(shown.getByText(/ne sera plus jamais affichée/)).toBeVisible();
  const key = await shown.getByRole('textbox').inputValue();
  expect(key).toMatch(/^jmcp_[0-9a-f]{8}_[\w-]{32}$/);
  await shot(page, '20-cle-affichee');
  await shown.getByRole('button', { name: "J'ai copié la clé" }).click();

  // Une fois fermée, la clé n'existe plus nulle part dans la page.
  await expect(win.getByRole('cell', { name: 'Claude Desktop', exact: true })).toBeVisible();
  await expect(win.getByText(`jmcp_${key.split('_')[1]}…`)).toBeVisible();
  expect(await page.content()).not.toContain(key);
  await shot(page, '21-cles');

  // La clé fonctionne, limitée au module choisi et en lecture seule.
  const names = await mcpTools(key);
  expect(names).toContain('ping_monitor_get_status');
  expect(names).not.toContain('ping_monitor_check_now');
  expect(names.some((n) => n.startsWith('system_health_'))).toBe(false);

  // Révocation : refus immédiat côté MCP.
  await win.getByRole('button', { name: 'Révoquer Claude Desktop' }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: 'Révoquer' }).click();
  await expect(win.getByText('Révoquée')).toBeVisible();
  await expect(mcpTools(key)).rejects.toThrow();
});

test('un lecteur ne voit ni les clés MCP ni l\'export, et le serveur refuse aussi', async ({ page, request }) => {
  await login(page, 'viewer@example.com');
  await expect(page.getByTestId('dock-modules')).toBeVisible();
  await launcherHas(page, 'mcpkeys', false);
  await openApp(page, 'preferences');
  await expect(page.getByRole('button', { name: 'Exporter la configuration' })).toHaveCount(0);

  const token = (await (await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'viewer@example.com', password: PASSWORD } })).json()).accessToken;
  const h = { authorization: `Bearer ${token}` };
  expect((await request.get(`${BACKEND}/api/mcp-keys`, { headers: h })).status()).toBe(403);
  expect((await request.get(`${BACKEND}/api/export`, { headers: h })).status()).toBe(403);
});

test('journal filtré par module + export de configuration sans secret', async ({ page, request }) => {
  const token = (await (await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: PASSWORD } })).json()).accessToken;
  const h = { authorization: `Bearer ${token}` };
  const mk = async (moduleId: string, name: string, config: object) => (await (await request.post(`${BACKEND}/api/instances`, { headers: h, data: { moduleId, name, config } })).json()).id as string;
  const dead = await mk('ping-monitor', 'cible-morte', { kind: 'tcp', host: '127.0.0.1', port: 1, failThreshold: 1 });
  await mk('system-health', 'export-sh', { diskPath: '/', memWarn: 1 });
  await request.post(`${BACKEND}/api/modules/ping-monitor/instances/${dead}/check`, { headers: h });

  await login(page, 'admin@example.com');
  await openApp(page, 'events');
  const win = page.getByTestId('window-events');
  await expect(win.getByText('Cible hors service').first()).toBeVisible();
  await win.getByLabel('Module', { exact: true }).selectOption('system-health');
  await expect(win.getByText('Cible hors service')).toHaveCount(0);
  await win.getByLabel('Module', { exact: true }).selectOption('ping-monitor');
  await expect(win.getByText('Cible hors service').first()).toBeVisible();
  await shot(page, '22-journal');

  await openApp(page, 'preferences');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Exporter la configuration' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^ologicos-config-\d{4}-\d{2}-\d{2}\.json$/);
  const text = await fs.readFile((await download.path())!, 'utf8');
  const data = JSON.parse(text);
  expect(data.format).toBe('ologicos-config/1');
  expect(data.instances.map((i: { name: string }) => i.name)).toContain('cible-morte');
  expect(text).not.toMatch(/passwordHash|keyHash|jmcp_[0-9a-f]{8}_[\w-]{32}/);
});
