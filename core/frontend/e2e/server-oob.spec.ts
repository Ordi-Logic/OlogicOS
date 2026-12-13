// E2E du module REEL server-oob : bureau, espace de travail, MCP. Aucun BMC : l'hôte pointe un port fermé (résultat « injoignable »).
import net from 'node:net';
import { expect, test } from '@playwright/test';
import { openApp, launcherHas } from './helpers';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BACKEND = 'http://127.0.0.1:3101';
const MCP_KEY = 'e2e-mcp-root-key-0123456789-abc';

test('server-oob : dock, espace de travail, serveur injoignable, outils MCP', async ({ page, request }) => {
  const tmp = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => tmp.once('listening', r));
  const deadPort = (tmp.address() as net.AddressInfo).port;
  await new Promise((r) => tmp.close(r));

  const login = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
  const token = (await login.json()).accessToken as string;
  const created = await request.post(`${BACKEND}/api/instances`, {
    headers: { authorization: `Bearer ${token}` },
    data: { moduleId: 'server-oob', name: 'r730-e2e', config: { instanceName: 'r730-e2e', vendor: 'dell-idrac', protocol: 'redfish', host: '127.0.0.1', httpsPort: deadPort, username: 'root', password: 'e2e-bmc-secret', pollingIntervalSec: 5 } },
  });
  expect(created.status(), await created.text()).toBe(201);
  const id = (await created.json()).id as string;
  // Le secret n'est jamais renvoyé.
  expect(await (await request.get(`${BACKEND}/api/instances/${id}`, { headers: { authorization: `Bearer ${token}` } })).text()).not.toContain('e2e-bmc-secret');

  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill('admin@example.com');
  await page.getByLabel('Mot de passe').fill('e2e-password-1');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await launcherHas(page, 'server-oob');

  await openApp(page, 'server-oob');
  const ws = page.getByTestId('window-workspace').last();
  await expect(ws.getByRole('heading', { name: /iDRAC \/ IPMI/ })).toBeVisible();
  await expect(ws.getByTestId('oob-power-badge')).toBeVisible();
  // Première collecte : l'instance est joignable côté OlogicOS mais pas le BMC → message d'erreur traduit, pas de plantage.
  await ws.getByRole('button', { name: 'Actualiser' }).click();
  await expect(ws.getByText(/BMC injoignable|Chargement|Aucune collecte/).first()).toBeVisible();

  // MCP : outils déclarés, un échec propre (code, sans secret).
  const c = new Client({ name: 'e2e', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${MCP_KEY}` } } }));
  const names = (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('server_oob_')).sort();
  expect(names).toEqual(['server_oob_get_telemetry', 'server_oob_get_topology_facts', 'server_oob_power_action', 'server_oob_read_sel_logs', 'server_oob_set_fan_speed']);
  const r = await c.callTool({ name: 'server_oob_read_sel_logs', arguments: { instanceId: id } });
  expect(JSON.stringify(r)).not.toContain('e2e-bmc-secret');
  await c.close();
});
