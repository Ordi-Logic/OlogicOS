// E2E du module REEL opnsense : faux OPNsense HTTPS (avec os-haproxy + os-acme-client, sans os-nginx),
// détection des plugins, onglets conditionnels, renouvellement ACME, configtest bloquant, édition d'un real server, MCP.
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
const API_KEY = 'e2e-opn-key'; const API_SECRET = 'e2e-opn-secret-value';
const SRV = '22222222-2222-3333-4444-555555555555';
const CRT = '33333333-2222-3333-4444-555555555555';
const DAY = 86_400;

test('opnsense : plugins détectés, onglets conditionnels, ACME, configtest bloquant, real server, MCP, plugin retiré', async ({ page, request }) => {
  const dir = mkdtempSync(join(tmpdir(), 'opn-e2e-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });

  const world = {
    packages: ['os-haproxy', 'os-acme-client'], configtest: '[ALERT] parsing error in backend',
    server: { enabled: '1', name: 'web1', address: '10.0.0.5', port: '8080', weight: '10', mode: 'active' },
    calls: [] as string[], bodies: [] as { path: string; body: unknown }[],
  };
  const rootGet = (path: string): unknown => {
    switch (path) {
      case 'core/firmware/info': return { package: world.packages.map((name) => ({ name, installed: '1' })) };
      case 'core/firmware/status': return { status: 'none', product: { product_version: '24.7.5' }, updates: '0', needs_reboot: '0' };
      case 'diagnostics/system/systemInformation': return { name: 'fw-e2e', versions: ['OPNsense 24.7.5-amd64'] };
      case 'diagnostics/system/systemTime': return { uptime: '2 days, 03:04:05', loadavg: '0.10, 0.20, 0.30' };
      case 'diagnostics/system/systemResources': return { memory: { total: '1000', used: 250 } };
      case 'diagnostics/system/systemDisk': return { devices: [{ mountpoint: '/', used_pct: 12 }] };
      case 'diagnostics/activity/getActivity': return { headers: ['last pid: 1', 'CPU: 3.0% user, 0.0% nice, 2.0% system, 0.0% interrupt, 95.0% idle'] };
      case 'diagnostics/system/systemTemperature': return [{ temperature: '41.5' }];
      case 'interfaces/overview/interfacesInfo': return { rows: [{ identifier: 'wan', description: 'WAN', device: 'em0', status: 'up', ipv4: [{ ipaddr: '203.0.113.2/24' }], ipv6: [], statistics: {} }] };
      case 'routes/gateway/status': return { items: [{ name: 'WAN_GW', address: '203.0.113.1', status: 'none', status_translated: 'Online', delay: '4.2 ms', stddev: '0.3 ms', loss: '0.0 %' }] };
      case 'haproxy/service/status': return { status: 'running' };
      case 'haproxy/service/configtest': return { result: world.configtest };
      default: return undefined;
    }
  };
  const rootPost = (path: string): unknown => {
    switch (path) {
      case 'core/service/search': return { rows: [{ id: 'unbound', name: 'unbound', description: 'Unbound DNS', running: 1, locked: 0 }] };
      case 'diagnostics/firewall/query_states': return { total: 3, rows: [] };
      case 'firewall/filter/searchRule': return { total: 0, rows: [] };
      case 'kea/leases4/search': return { rows: [] };
      case 'haproxy/settings/searchFrontends': return { rows: [{ uuid: SRV, enabled: '1', name: 'fe-https', bind: '0.0.0.0:443', mode: 'http' }] };
      case 'haproxy/settings/searchBackends': return { rows: [{ uuid: CRT, enabled: '1', name: 'pool-web', algorithm: 'roundrobin', mode: 'http' }] };
      case 'haproxy/settings/searchServers': return { rows: [{ uuid: SRV, ...world.server }] };
      case 'acmeclient/certificates/searchCertificate': return { rows: [{ uuid: CRT, enabled: '1', name: 'a.example.org', altNames: 'b.example.org', ca: 'letsencrypt', validationMethod: 'dns01', statusCode: '200', lastUpdate: String(Math.floor(Date.now() / 1000) - 80 * DAY + 3600) }] };
      case 'acmeclient/accounts/searchAccount': return { rows: [{ uuid: CRT, enabled: '1', name: 'acct', email: 'ops@example.org', ca: 'letsencrypt', statusCode: '200' }] };
      case 'acmeclient/actions/searchAction': return { rows: [] };
      default: return undefined;
    }
  };
  const server = https.createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const path = (req.url ?? '').replace(/^\/api\//, '');
      const send = (code: number, obj: unknown) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
      if (req.headers.authorization !== `Basic ${Buffer.from(`${API_KEY}:${API_SECRET}`).toString('base64')}`) return send(401, {});
      world.calls.push(`${req.method} ${path}`);
      if (raw) world.bodies.push({ path, body: JSON.parse(raw) });
      const plugin = /^(haproxy|nginx|acmeclient)\//.exec(path)?.[1];
      const installed = plugin === 'haproxy' ? 'os-haproxy' : plugin === 'nginx' ? 'os-nginx' : plugin === 'acmeclient' ? 'os-acme-client' : null;
      if (installed && !world.packages.includes(installed)) return send(404, {}); // plugin absent : le module ne doit jamais arriver ici
      if (path === 'haproxy/service/reconfigure') return send(200, { status: 'ok' });
      if (path.startsWith('haproxy/settings/getServer/')) return send(200, { server: { ...world.server } });
      if (path.startsWith('haproxy/settings/setServer/')) { Object.assign(world.server, (JSON.parse(raw) as { server: Record<string, string> }).server); return send(200, { result: 'saved' }); }
      if (path.startsWith('haproxy/settings/toggleServer/')) { world.server.enabled = path.endsWith('/1') ? '1' : '0'; return send(200, { result: path.endsWith('/1') ? 'Enabled' : 'Disabled' }); }
      if (path.startsWith('acmeclient/certificates/signCertificate/')) return send(200, { status: 'ok' });
      const data = req.method === 'GET' ? rootGet(path) : rootPost(path);
      return data === undefined ? send(404, {}) : send(200, data);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as import('node:net').AddressInfo).port;

  let cleanup: (() => Promise<unknown>) | undefined;
  try {
    const login = await request.post(`${BACKEND}/api/auth/login`, { data: { email: 'admin@example.com', password: 'e2e-password-1' } });
    const headers = { authorization: `Bearer ${(await login.json()).accessToken as string}` };
    const created = await request.post(`${BACKEND}/api/instances`, {
      headers, data: { moduleId: 'opnsense', name: 'OPN-e2e', config: { instanceName: 'OPN-e2e', host: '127.0.0.1', port, apiKey: API_KEY, apiSecret: API_SECRET, ignoreSslErrors: true, pollingIntervalSec: 10 } },
    });
    expect(created.status(), await created.text()).toBe(201);
    const id = (await created.json()).id as string;
    cleanup = () => request.delete(`${BACKEND}/api/instances/${id}`, { headers }).catch(() => undefined); // l'autre spec OPNsense partage ce backend
    const mod = `${BACKEND}/api/modules/opnsense/instances/${id}`;
    const snap = async () => ((await (await request.post(`${mod}/refresh`, { headers, data: {} })).json()) as { snapshot: { capabilities: Record<string, boolean>; proxy: { acme?: { minDaysLeft: number | null } } } }).snapshot;

    // Détection : HAProxy + ACME, pas Nginx ; aucune requête nginx/ n'a été émise.
    const s1 = await snap();
    expect(s1.capabilities).toEqual({ haproxy: true, nginx: false, acme: true });
    expect(s1.proxy.acme?.minDaysLeft).toBe(10);
    expect(world.calls.some((c) => /\bnginx\//.test(c))).toBe(false);

    await page.goto('/');
    await page.getByLabel('Adresse e-mail').fill('admin@example.com');
    await page.getByLabel('Mot de passe').fill('e2e-password-1');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await launcherHas(page, 'opnsense');
    await openApp(page, 'opnsense');
    const ws = page.getByTestId('window-workspace').last();
    await expect(ws.getByRole('tab', { name: 'ACME / Certificats SSL' })).toBeVisible();
    await expect(ws.getByRole('tab', { name: 'HAProxy' })).toBeVisible();
    await expect(ws.getByRole('tab', { name: 'Nginx' })).toHaveCount(0);

    // ACME : jours restants, SANs, challenge, renouvellement.
    await ws.getByRole('tab', { name: 'ACME / Certificats SSL' }).click();
    const row = ws.getByTestId('opnsense-row-acme-certificates');
    await expect(row).toContainText('a.example.org');
    await expect(row).toContainText('b.example.org');
    await expect(row).toContainText('DNS-01');
    await expect(row).toContainText('10 jours');
    await row.getByRole('button', { name: 'Renouveler maintenant' }).click();
    await expect(ws.getByRole('status')).toContainText('Renouvellement lancé.');
    expect(world.calls).toContain(`POST acmeclient/certificates/signCertificate/${CRT}`);

    // HAProxy : configtest invalide → application bloquée.
    await ws.getByRole('tab', { name: 'HAProxy' }).click();
    await ws.getByRole('button', { name: 'Real Servers' }).click();
    await expect(ws.getByText('web1')).toBeVisible();
    await ws.getByRole('button', { name: 'Tester la configuration & Appliquer' }).click();
    await expect(ws.getByTestId('opnsense-haproxy-error')).toContainText('configuration non appliquée');
    expect(world.calls).toContain('GET haproxy/service/configtest');
    expect(world.calls).not.toContain('POST haproxy/service/reconfigure');

    // Configuration corrigée → configtest puis reconfigure, dans cet ordre.
    world.configtest = 'Configuration file is valid';
    await ws.getByRole('button', { name: 'Tester la configuration & Appliquer' }).click();
    await expect(ws.getByRole('status')).toContainText('Configuration testée et appliquée.');
    expect(world.calls.lastIndexOf('POST haproxy/service/reconfigure')).toBeGreaterThan(world.calls.lastIndexOf('GET haproxy/service/configtest'));

    // Édition rapide d'un real server.
    await ws.getByRole('button', { name: 'Modifier web1' }).click();
    const form = page.getByTestId('opnsense-drawer');
    await form.getByLabel('Port', { exact: true }).fill('9090');
    await form.getByLabel('Mode', { exact: true }).selectOption('backup');
    await form.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(form).toHaveCount(0);
    expect(world.server).toMatchObject({ port: '9090', mode: 'backup', address: '10.0.0.5' });

    // MCP : outils déclarés (annotations), état proxy/SSL, mise en maintenance appliquée, aucun secret.
    const c = new Client({ name: 'e2e', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${BACKEND}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${MCP_KEY}` } } }));
    const tools = (await c.listTools()).tools;
    const by = (n: string) => tools.find((t) => t.name === n);
    expect(by('opnsense_get_proxy_and_ssl_status')?.annotations?.readOnlyHint).toBe(true);
    expect(by('opnsense_haproxy_toggle_server')?.annotations?.destructiveHint).toBe(true);
    expect(by('opnsense_acme_renew_certificate')?.annotations?.destructiveHint).toBe(true);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await c.callTool({ name, arguments: { instanceId: id, ...args } });
      return { text: (r.content as { text: string }[])[0].text, isError: r.isError };
    };
    const st = await call('opnsense_get_proxy_and_ssl_status', {});
    expect(st.text).not.toContain(API_SECRET);
    const parsed = JSON.parse(st.text);
    expect(parsed.plugins).toEqual({ 'os-haproxy': true, 'os-nginx': false, 'os-acme-client': true });
    expect(parsed.acme.certificates[0]).toMatchObject({ commonName: 'a.example.org', daysLeft: 10 });
    expect(parsed.nginx).toBeUndefined();
    const t = JSON.parse((await call('opnsense_haproxy_toggle_server', { serverUuid: SRV, enabled: false, mode: 'disabled' })).text);
    expect(t).toMatchObject({ applied: true, mode: 'disabled' });
    expect(world.server.mode).toBe('disabled');
    expect((await call('opnsense_haproxy_toggle_server', { serverUuid: '../../core/system/reboot', enabled: false })).isError).toBe(true);
    await c.close();

    // Plugins retirés côté pare-feu : redétection forcée → onglets disparus, plus aucun appel à ces API.
    world.packages = [];
    const before = world.calls.length;
    const s2 = await snap();
    expect(s2.capabilities).toEqual({ haproxy: false, nginx: false, acme: false });
    expect(world.calls.slice(before).some((x) => /(haproxy|nginx|acmeclient)\//.test(x))).toBe(false);
    await ws.getByRole('button', { name: 'Rafraîchir' }).click();
    await expect(ws.getByRole('tab', { name: 'HAProxy' })).toHaveCount(0);
    await expect(ws.getByRole('tab', { name: 'ACME / Certificats SSL' })).toHaveCount(0);
    await expect(ws.getByRole('tab', { name: "Vue d'ensemble" })).toHaveAttribute('aria-selected', 'true');
  } finally {
    await cleanup?.();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});
