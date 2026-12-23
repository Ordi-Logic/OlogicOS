import http from 'node:http';
import net from 'node:net';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { openApp, launcherHas, selectModule } from './helpers';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BACKEND = 'http://127.0.0.1:3101';
const MCP_KEY = 'e2e-mcp-root-key-0123456789-abc';
const shot = (page: Page, name: string) => page.screenshot({ path: `e2e/screens/${name}.png` });

let upA: http.Server; let upB: http.Server; let portA = 0; let portB = 0; let portDead = 0;

test.beforeAll(async () => {
  const mk = () => http.createServer((_q, r) => r.end('ok'));
  upA = mk(); upB = mk();
  await Promise.all([upA, upB].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
  portA = (upA.address() as net.AddressInfo).port; portB = (upB.address() as net.AddressInfo).port;
  const tmp = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => tmp.once('listening', r));
  portDead = (tmp.address() as net.AddressInfo).port;
  await new Promise((r) => tmp.close(r));
});
test.afterAll(async () => { for (const s of [upA, upB]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); } });

async function adminToken(request: APIRequestContext) {
  const r = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
  return (await r.json()).accessToken as string;
}
async function createInstance(request: APIRequestContext, token: string, moduleId: string, name: string, config: Record<string, unknown>) {
  const r = await request.post(`${BACKEND}/api/instances`, { headers: { authorization: `Bearer ${token}` }, data: { moduleId, name, config } });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()).id as string;
}

test('modules POC : 3 cibles, widgets, vérification, panne, santé système, MCP', async ({ page, request }) => {
  const token = await adminToken(request);

  // Le formulaire généré depuis le manifeste crée une instance (select, nombre, booléen, durée).
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill('admin@example.com');
  await page.getByLabel('Mot de passe').fill('e2e-password-1');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await launcherHas(page, 'ping-monitor');
  await launcherHas(page, 'system-health');
  await launcherHas(page, '_template', false);

  await openApp(page, 'instances');
  const win = page.getByTestId('window-instances');
  await selectModule(page, 'Surveillance réseau');
  await page.getByRole('button', { name: 'Nouvelle instance' }).click();
  const dlg = page.getByRole('dialog').last();
  await dlg.getByLabel("Nom de l'instance").fill('site-a');
  await dlg.getByLabel(/Type de test/).selectOption('http');
  await dlg.getByLabel(/Hôte ou adresse IP/).fill('127.0.0.1');
  await dlg.getByLabel(/^Port/).fill(String(portA));
  await dlg.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('cell', { name: 'site-a', exact: true })).toBeVisible();
  await shot(page, '10-poc-instances');

  // Données invalides refusées avec le détail du serveur (port hors bornes).
  await page.getByRole('button', { name: 'Nouvelle instance' }).click();
  const bad = page.getByRole('dialog').last();
  await bad.getByLabel("Nom de l'instance").fill('mauvais');
  await bad.getByLabel(/Hôte ou adresse IP/).fill('127.0.0.1');
  await bad.getByLabel(/^Port/).fill('70000');
  await bad.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(bad.getByRole('alert').first()).toBeVisible();
  await bad.getByRole('button', { name: 'Annuler' }).click();

  // Deux autres cibles + une instance de santé système, par l'API.
  const idB = await createInstance(request, token, 'ping-monitor', 'site-b', { kind: 'http', host: '127.0.0.1', port: portB });
  const idDead = await createInstance(request, token, 'ping-monitor', 'panne', { kind: 'tcp', host: '127.0.0.1', port: portDead, failThreshold: 1 });
  await createInstance(request, token, 'system-health', 'racine', { diskPath: '/' });
  await win.getByRole('button', { name: 'Fermer' }).click();

  // Widgets : un agrégé (3 cibles) et la santé système.
  const addWidget = async (moduleName: RegExp, instance: string) => {
    await page.getByRole('button', { name: /Organiser le bureau|Terminer/ }).first().click();
    await page.getByRole('button', { name: 'Ajouter un widget' }).click();
    const d = page.getByRole('dialog').last();
    await d.getByLabel('Module', { exact: true }).selectOption({ label: (await d.getByLabel('Module', { exact: true }).locator('option').allTextContents()).find((x) => moduleName.test(x))! });
    await d.getByLabel('Instance').selectOption({ label: instance });
    await d.getByRole('button', { name: 'Ajouter au bureau' }).click();
    await page.getByRole('button', { name: 'Terminer' }).click();
  };
  await addWidget(/Surveillance réseau/, 'Toutes les instances');
  await addWidget(/Santé système/, 'racine');
  for (const n of ['site-a', 'site-b', 'panne']) await expect(page.getByTestId('ping-row').filter({ hasText: n })).toHaveCount(1);
  await expect(page.getByTestId('health-card')).toBeVisible();
  await expect(page.getByRole('meter', { name: 'Processeur' })).toBeVisible();

  await shot(page, '13-poc-bureau');

  // Espace de travail : « Vérifier maintenant » met à jour l'état en temps réel.
  await openApp(page, 'ping-monitor');
  const ws = page.getByTestId('window-workspace');
  await ws.getByLabel('Instance', { exact: true }).selectOption({ label: 'panne' });
  await ws.getByRole('button', { name: 'Vérifier maintenant' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /hors service|panne|ping-monitor/i }).first()).toBeVisible({ timeout: 20_000 });
  await expect(ws.getByText('Hors service')).toBeVisible();
  await ws.getByLabel('Instance', { exact: true }).selectOption({ label: 'site-a' });
  await ws.getByRole('button', { name: 'Vérifier maintenant' }).click();
  await expect(ws.getByText('Opérationnel')).toBeVisible();
  await expect(ws.getByRole('img', { name: 'Latence' })).toBeVisible();
  await shot(page, '11-poc-workspace');

  // Santé système : jauges réelles dans l'espace de travail.
  await openApp(page, 'system-health');
  const hw = page.getByTestId('window-workspace').last();
  await expect(hw.getByRole('meter', { name: /Gio|GiB/ }).first()).toBeVisible();
  await shot(page, '12-poc-sante');

  // Le journal contient l'alerte persistée (événement `ping-monitor.down`).
  const events = await (await request.get(`${BACKEND}/api/events?severity=warning`, { headers: { authorization: `Bearer ${token}` } })).json();
  expect(JSON.stringify(events)).toContain('ping-monitor.down');

  // MCP : un client externe interroge les mêmes instances avec la clé API.
  const mcp = new Client({ name: 'e2e', version: '1' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${MCP_KEY}` } } }));
  try {
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['ping_monitor_get_status', 'ping_monitor_check_now', 'system_health_get_metrics', 'ologicos_list_instances']));
    const st = JSON.parse(((await mcp.callTool({ name: 'ping_monitor_get_status', arguments: { instanceId: idDead } })).content as { text: string }[])[0]!.text);
    expect(st.status).toBe('down');
    const chk = JSON.parse(((await mcp.callTool({ name: 'ping_monitor_check_now', arguments: { instanceId: idB } })).content as { text: string }[])[0]!.text);
    expect(chk.status).toBe('ok');
    const bogus = await mcp.callTool({ name: 'ping_monitor_get_status', arguments: { instanceId: 'inexistante' } });
    expect(bogus.isError).toBe(true);
  } finally { await mcp.close(); }
});
