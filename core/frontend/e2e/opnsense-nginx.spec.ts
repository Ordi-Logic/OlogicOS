// E2E de l'onglet Nginx du module REEL opnsense : faux OPNsense HTTPS avec os-nginx SEUL (ni HAProxy ni ACME).
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { openApp, launcherHas } from './helpers';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BACKEND = 'http://127.0.0.1:3101';
const MCP_KEY = 'e2e-mcp-root-key-0123456789-abc';
const API_KEY = 'e2e-nginx-key'; const API_SECRET = 'e2e-nginx-secret-value';
const HTTP = '44444444-2222-3333-4444-555555555555';
const LOC = '55555555-2222-3333-4444-555555555555';
const UP = '66666666-2222-3333-4444-555555555555';
const UPS = '77777777-2222-3333-4444-555555555555';

test('opnsense : onglet Nginx seul, activations, reconfigure avec et sans configtest, MCP', async ({ page, request }) => {
  const dir = mkdtempSync(join(tmpdir(), 'opn-ngx-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });

  const world = {
    enabled: { [HTTP]: '1', [LOC]: '1', [UP]: '1', [UPS]: '1' } as Record<string, string>,
    configtest: null as string | null, // null → l'API configtest n'existe pas (404) ; sinon sortie renvoyée
    calls: [] as string[],
  };
  const R: Record<string, () => unknown> = {
    'GET core/firmware/info': () => ({ package: [{ name: 'os-nginx', installed: '1' }, { name: 'os-haproxy', installed: '0' }] }),
    'GET core/firmware/status': () => ({ status: 'none', product: { product_version: '24.7.5' }, updates: '0', needs_reboot: '0' }),
    'GET diagnostics/system/systemInformation': () => ({ name: 'fw-ngx', versions: ['OPNsense 24.7.5-amd64'] }),
    'GET diagnostics/system/systemTime': () => ({ uptime: '1 day, 01:00:00', loadavg: '0.1, 0.2, 0.3' }),
    'GET diagnostics/system/systemResources': () => ({ memory: { total: '1000', used: 250 } }),
    'GET diagnostics/activity/getActivity': () => ({ headers: ['CPU: 3.0% user, 0.0% nice, 2.0% system, 0.0% interrupt, 95.0% idle'] }),
    'GET interfaces/overview/interfacesInfo': () => ({ rows: [{ identifier: 'wan', description: 'WAN', device: 'em0', status: 'up', ipv4: [{ ipaddr: '203.0.113.2/24' }], ipv6: [], statistics: {} }] }),
    'GET routes/gateway/status': () => ({ items: [{ name: 'WAN_GW', status: 'none', delay: '4.2 ms', loss: '0.0 %' }] }),
    'POST core/service/search': () => ({ rows: [] }),
    'GET nginx/service/status': () => ({ status: 'running' }),
    'POST nginx/settings/searchhttpserver': () => ({ rows: [{ uuid: HTTP, enabled: world.enabled[HTTP], servername: 'www.example.org', listen_http_address: '80', listen_https_address: '443', certificate: 'cert-www', https_only: '1' }] }),
    'POST nginx/settings/searchlocation': () => ({ rows: [{ uuid: LOC, enabled: world.enabled[LOC], urlpattern: '/api', upstream: 'pool-app', websockets: '1' }] }),
    'POST nginx/settings/searchupstream': () => ({ rows: [{ uuid: UP, enabled: world.enabled[UP], description: 'pool-app', serverentries: '10.0.0.9' }] }),
    'POST nginx/settings/searchupstreamserver': () => ({ rows: [{ uuid: UPS, enabled: world.enabled[UPS], server: '10.0.0.9', port: '3000', priority: '1' }] }),
  };
  const server = https.createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
    req.resume();
    req.on('end', () => {
      const path = (req.url ?? '').replace(/^\/api\//, '');
      const send = (code: number, obj: unknown) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
      if (req.headers.authorization !== `Basic ${Buffer.from(`${API_KEY}:${API_SECRET}`).toString('base64')}`) return send(401, {});
      world.calls.push(`${req.method} ${path}`);
      if (/^(haproxy|acmeclient)\//.test(path)) return send(404, {}); // plugins absents : ne doivent jamais être appelés
      const t = /^nginx\/settings\/toggle(?:Httpserver|Location|Upstreamserver|Upstream)\/([0-9a-f-]{36})\/([01])$/.exec(path);
      if (t) { world.enabled[t[1]] = t[2]; return send(200, { result: t[2] === '1' ? 'Enabled' : 'Disabled' }); }
      if (path === 'nginx/service/configtest') return world.configtest === null ? send(404, {}) : send(200, { result: world.configtest });
      if (path === 'nginx/service/reconfigure') return send(200, { status: 'ok' });
      const f = R[`${req.method} ${path}`];
      return f ? send(200, f()) : send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as import('node:net').AddressInfo).port;

  let cleanup: (() => Promise<unknown>) | undefined;
  try {
    const login = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
    const headers = { authorization: `Bearer ${(await login.json()).accessToken as string}` };
    const created = await request.post(`${BACKEND}/api/instances`, {
      headers, data: { moduleId: 'opnsense', name: 'OPN-nginx', config: { instanceName: 'OPN-nginx', host: '127.0.0.1', port, apiKey: API_KEY, apiSecret: API_SECRET, ignoreSslErrors: true, pollingIntervalSec: 10 } },
    });
    expect(created.status(), await created.text()).toBe(201);
    const id = (await created.json()).id as string;
    cleanup = () => request.delete(`${BACKEND}/api/instances/${id}`, { headers }).catch(() => undefined); // l'autre spec OPNsense partage ce backend
    const mod = `${BACKEND}/api/modules/opnsense/instances/${id}`;
    const snap = (await (await request.post(`${mod}/refresh`, { headers, data: {} })).json()).snapshot;
    expect(snap.capabilities).toEqual({ haproxy: false, nginx: true, acme: false });
    expect(snap.proxy.nginx.status).toBe('running');
    expect(world.calls.some((c) => /(haproxy|acmeclient)\//.test(c))).toBe(false);

    await page.goto('/');
    await page.getByLabel('Adresse e-mail').fill('admin@example.com');
    await page.getByLabel('Mot de passe').fill('e2e-password-1');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await launcherHas(page, 'opnsense');
    await openApp(page, 'opnsense');
    const ws = page.getByTestId('window-workspace').last();
    await expect(ws.getByRole('tab', { name: 'Nginx' })).toBeVisible();
    await expect(ws.getByRole('tab', { name: 'HAProxy' })).toHaveCount(0);
    await expect(ws.getByRole('tab', { name: 'ACME / Certificats SSL' })).toHaveCount(0);

    // Les trois sections et leur contenu.
    await ws.getByRole('tab', { name: 'Nginx' }).click();
    await expect(ws.getByText('www.example.org')).toBeVisible();
    await expect(ws.getByText('cert-www')).toBeVisible();

    // Désactivation d'un serveur HTTP : appel de toggle, état relu, message « non appliquée ».
    const sw = ws.getByRole('checkbox', { name: 'Activer/désactiver www.example.org' });
    await expect(sw).toBeChecked();
    await sw.click();
    await expect(sw).not.toBeChecked();
    await expect(ws.getByRole('status')).toContainText('non appliquée');
    expect(world.enabled[HTTP]).toBe('0');
    expect(world.calls).toContain(`POST nginx/settings/toggleHttpserver/${HTTP}/0`);
    await ws.getByRole('button', { name: 'Locations' }).click();
    await expect(ws.getByText('/api')).toBeVisible();
    await ws.getByRole('button', { name: 'Upstreams', exact: true }).click();
    await expect(ws.getByText('pool-app').first()).toBeVisible();
    await ws.getByRole('button', { name: 'Upstream Servers' }).click();
    await expect(ws.getByText('3000')).toBeVisible();
    await ws.getByRole('checkbox', { name: 'Activer/désactiver 10.0.0.9' }).click(); // upstream server
    await expect.poll(() => world.enabled[UPS]).toBe('0');
    expect(world.calls).toContain(`POST nginx/settings/toggleUpstreamserver/${UPS}/0`);

    // Reconfigurer sans API configtest (404) : appliqué quand même.
    await ws.getByRole('button', { name: 'Appliquer & Recharger le service' }).click();
    await expect(ws.getByTestId('opnsense-nginx-bar').getByRole('status')).toContainText('Configuration appliquée.');
    expect(world.calls).toContain('POST nginx/service/reconfigure');

    // Avec configtest en échec : bloqué, aucun reconfigure supplémentaire.
    world.configtest = 'nginx: [emerg] unknown directive "foo"';
    const reconfigures = () => world.calls.filter((c) => c === 'POST nginx/service/reconfigure').length;
    const n = reconfigures();
    await ws.getByRole('button', { name: 'Appliquer & Recharger le service' }).click();
    await expect(ws.getByRole('alert')).toContainText('configuration non appliquée');
    expect(reconfigures()).toBe(n);
    // Corrigé : configtest puis reconfigure.
    world.configtest = 'syntax is ok';
    await ws.getByRole('button', { name: 'Appliquer & Recharger le service' }).click();
    await expect.poll(reconfigures).toBe(n + 1);
    expect(world.calls.lastIndexOf('POST nginx/service/reconfigure')).toBeGreaterThan(world.calls.lastIndexOf('GET nginx/service/configtest'));

    // Réactivation, puis MCP : état Nginx, pas d'HAProxy/ACME, aucun secret.
    await ws.getByRole('button', { name: 'Serveurs HTTP/HTTPS' }).click();
    await sw.click();
    await expect(sw).toBeChecked();
    const c = new Client({ name: 'e2e', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${MCP_KEY}` } } }));
    const r = await c.callTool({ name: 'opnsense_get_proxy_and_ssl_status', arguments: { instanceId: id } });
    const text = (r.content as { text: string }[])[0].text;
    expect(text).not.toContain(API_SECRET);
    const parsed = JSON.parse(text);
    expect(parsed.plugins).toEqual({ 'os-haproxy': false, 'os-nginx': true, 'os-acme-client': false });
    expect(parsed.nginx.status).toBe('running');
    expect(parsed.nginx.servers[0]).toMatchObject({ serverNames: ['www.example.org'], forceHttps: true, enabled: true });
    expect(parsed.haproxy).toBeUndefined(); expect(parsed.acme).toBeUndefined();
    // Un plugin absent refuse les outils qui le ciblent.
    const bad = await c.callTool({ name: 'opnsense_haproxy_toggle_server', arguments: { instanceId: id, serverUuid: HTTP, enabled: false } });
    expect(bad.isError).toBe(true);
    await c.close();
    expect(world.calls.some((x) => /(haproxy|acmeclient)\//.test(x))).toBe(false);
  } finally {
    await cleanup?.();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});
