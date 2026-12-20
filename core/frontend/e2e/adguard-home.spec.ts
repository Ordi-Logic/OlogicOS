// E2E du module REEL adguard-home : faux AdGuard Home HTTP lancé par le test, bureau, espace de travail, MCP.
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { openApp, launcherHas } from './helpers';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BACKEND = 'http://127.0.0.1:3101';
const MCP_KEY = 'e2e-mcp-root-key-0123456789-abc';
const PASS = 'e2e-agh-secret-pass';

test('adguard-home : dock, tableau de bord, pause, exception depuis le journal, MCP', async ({ page, request }) => {
  const world = { protection: true, duration: 0, rules: [] as string[] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const path = (req.url ?? '').replace(/^\/control\//, '').split('?')[0];
      const send = (data: unknown) => { res.setHeader('content-type', typeof data === 'string' ? 'text/plain' : 'application/json'); res.end(typeof data === 'string' ? data : JSON.stringify(data)); };
      if (req.headers.authorization !== `Basic ${Buffer.from(`admin:${PASS}`).toString('base64')}`) { res.statusCode = 401; return send('no'); }
      const m = `${req.method} ${path}`;
      if (m === 'GET status') return send({ version: 'v0.107.52', running: true, protection_enabled: world.protection, protection_disabled_duration: world.duration, dns_port: 53, http_port: 3000 });
      if (m === 'GET stats') return send({ num_dns_queries: 1000, num_blocked_filtering: 250, avg_processing_time: 0.0123, dns_queries: [1, 4, 2, 6], blocked_filtering: [0, 1, 1, 2], top_queried_domains: [{ 'a.example': 9 }], top_blocked_domains: [{ 'ads.example': 7 }], top_clients: [{ '192.168.1.10': 5 }] });
      if (m === 'GET filtering/status') return send({ enabled: true, filters: [], whitelist_filters: [], user_rules: world.rules });
      if (m === 'POST protection') { const j = JSON.parse(body); world.protection = j.enabled; world.duration = j.duration ?? 0; return send('OK'); }
      if (m === 'GET querylog') return send({ oldest: '', data: [{ time: '2026-12-12T10:00:00Z', question: { name: 'ads.example', type: 'A' }, client: '192.168.1.10', reason: 'FilteredBlackList', rule: '||ads.example^', elapsedMs: '0.5' }] });
      if (m === 'POST filtering/set_rules') { world.rules = JSON.parse(body).rules; return send('OK'); }
      res.statusCode = 404; send('nf');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as import('node:net').AddressInfo).port;

  try {
    const login = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
    const token = (await login.json()).accessToken as string;
    const headers = { authorization: `Bearer ${token}` };
    const created = await request.post(`${BACKEND}/api/instances`, {
      headers, data: { moduleId: 'adguard-home', name: 'AdGuard-e2e', config: { instanceName: 'AdGuard-e2e', baseUrl: `http://127.0.0.1:${port}`, username: 'admin', password: PASS, ignoreSslErrors: true, pollingIntervalSec: 5 } },
    });
    expect(created.status(), await created.text()).toBe(201);
    const id = (await created.json()).id as string;
    expect(await (await request.get(`${BACKEND}/api/instances/${id}`, { headers })).text()).not.toContain(PASS);
    expect((await request.post(`${BACKEND}/api/modules/adguard-home/instances/${id}/refresh`, { headers, data: {} })).status()).toBe(200);

    await page.goto('/');
    await page.getByLabel('Adresse e-mail').fill('admin@example.com');
    await page.getByLabel('Mot de passe').fill('e2e-password-1');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await launcherHas(page, 'adguard-home');

    await openApp(page, 'adguard-home');
    const ws = page.getByTestId('window-workspace').last();
    await expect(ws.getByRole('heading', { name: 'AdGuard Home' })).toBeVisible();
    await expect(ws.getByTestId('adguard-kpi-queries')).toContainText(/1\s?000/);
    await expect(ws.getByTestId('adguard-kpi-blocked')).toContainText('25 %');
    await expect(ws.getByTestId('adguard-top-blocked')).toContainText('ads.example');
    await expect(ws.getByTestId('adguard-protection-state')).toHaveText('Protection active');

    // Pause 5 min : compte à rebours affiché, durée en ms reçue par AdGuard.
    await ws.getByRole('button', { name: 'Mettre en pause' }).click();
    await ws.getByRole('menuitem', { name: '5 minutes', exact: true }).click();
    await expect(ws.getByTestId('adguard-protection-state')).toContainText(/reprise dans [45]:\d\d/);
    expect(world.protection).toBe(false); expect(world.duration).toBe(300_000);
    await ws.getByRole('button', { name: 'Réactiver' }).click();
    await expect(ws.getByTestId('adguard-protection-state')).toHaveText('Protection active');

    // Journal : exception en un clic, avec confirmation.
    await ws.getByRole('tab', { name: 'Journal des requêtes' }).click();
    const row = ws.getByTestId('adguard-log-row').first();
    await expect(row.getByTestId('adguard-log-state')).toHaveText('Bloqué');
    await row.getByRole('button', { name: 'Autoriser' }).click();
    await page.getByRole('dialog', { name: 'Autoriser ce domaine ?' }).getByRole('button', { name: 'Autoriser' }).click();
    await expect(ws.getByRole('status')).toContainText('@@||ads.example^');
    expect(world.rules).toEqual(['@@||ads.example^']);

    // MCP : outils déclarés, statistiques, aucun secret.
    const c = new Client({ name: 'e2e', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${MCP_KEY}` } } }));
    const names = (await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('adguard_home_')).sort();
    expect(names).toEqual(['adguard_home_get_stats', 'adguard_home_list_dns_rewrites', 'adguard_home_manage_dns_rewrite', 'adguard_home_search_query_log', 'adguard_home_set_protection', 'adguard_home_toggle_custom_rule']);
    const r = await c.callTool({ name: 'adguard_home_get_stats', arguments: { instanceId: id } });
    expect(JSON.stringify(r)).toContain('ads.example');
    expect(JSON.stringify(r)).not.toContain(PASS);
    await c.close();
  } finally { server.closeAllConnections?.(); server.close(); }
});
