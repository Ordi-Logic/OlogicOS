// Module opnsense : chargé par le loader réel, face à un faux OPNsense HTTPS (certificat auto-signé généré à la volée).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as C from '../../../modules-homelab/opnsense/backend/collectors.js';
import * as A from '../../../modules-homelab/opnsense/backend/actions.js';
import * as P from '../../../modules-homelab/opnsense/backend/plugins.js';
import * as Acme from '../../../modules-homelab/opnsense/backend/acme.js';
import * as Haproxy from '../../../modules-homelab/opnsense/backend/haproxy.js';
import * as F from '../../../modules-homelab/opnsense/backend/firmware.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const KEY = 'AKEY-test-key'; const SECRET = 'ASECRET-very-secret-value';
const RULE = '11111111-2222-3333-4444-555555555555';
const SRV = '22222222-2222-3333-4444-555555555555';
const CRT = '33333333-2222-3333-4444-555555555555';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

let creds;
function cert() {
  if (creds) return creds;
  const dir = mkdtempSync(join(tmpdir(), 'opn-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  creds = { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) };
  return creds;
}

/** Faux OPNsense : enregistre les requêtes ; les compteurs d'interface augmentent à chaque lecture. */
async function fakeOpnsense({ validKey = KEY, packages, configtest = 'Configuration file is valid', certs, firmware } = {}) {
  const calls = []; let n = 0;
  const s = https.createServer(cert(), (req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const path = req.url.replace(/^\/api\//, '');
      calls.push({ method: req.method, path, body: body ? JSON.parse(body) : null });
      const want = `Basic ${Buffer.from(`${validKey}:${SECRET}`).toString('base64')}`;
      const send = (code, obj) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
      if (req.headers.authorization !== want) return send(401, { status: 401 });
      if (firmware) {
        if (path === 'core/firmware/status') return send(200, firmware.status);
        if (path === 'core/firmware/running') return send(200, { status: firmware.running ?? 'ready' });
        if (path === 'core/firmware/upgradestatus') return send(200, { status: 'running', log: firmware.log ?? '' });
        if (req.method === 'POST' && /^core\/firmware\/(check|update)$/.test(path)) return send(200, { status: firmware.accept ?? 'ok', msg_uuid: 'x' });
      }
      const R = {
        'core/firmware/status': { status: 'none', product: { product_version: '24.7.5' }, updates: '2', needs_reboot: '0' },
        'diagnostics/system/systemInformation': { name: 'fw1', versions: ['OPNsense 24.7.5-amd64'] },
        'diagnostics/system/systemTime': { uptime: '2 days, 03:04:05', loadavg: '0.10, 0.20, 0.30' },
        'diagnostics/system/systemResources': { memory: { total: '1000', used: 250 } },
        'diagnostics/system/systemDisk': { devices: [{ mountpoint: '/', used_pct: 12 }] },
        'diagnostics/activity/getActivity': { headers: ['last pid: 1', 'CPU: 3.0% user, 0.0% nice, 2.0% system, 0.0% interrupt, 95.0% idle'] },
        'diagnostics/system/systemTemperature': [{ temperature: '41.5' }],
        'interfaces/overview/interfacesInfo': { rows: [{ identifier: 'wan', description: 'WAN', device: 'em0', status: 'up', ipv4: [{ ipaddr: '203.0.113.2/24' }], ipv6: [], statistics: { 'bytes received': String(1000 + 125_000 * (++n)), 'bytes transmitted': String(500 + 12_500 * n), 'packets received': String(10 * n), 'packets transmitted': String(5 * n), 'input errors': '0', 'output errors': '0', drops: '0' } }, { identifier: 'lan', description: 'LAN', device: 'em1', status: 'up', ipv4: [{ ipaddr: '192.168.1.1/24' }], ipv6: [], statistics: {} }] },
        'routes/gateway/status': { items: [{ name: 'WAN_GW', address: '203.0.113.1', status: 'none', status_translated: 'Online', delay: '4.2 ms', stddev: '0.3 ms', loss: '0.0 %' }] },
        'core/service/search': { rows: [{ id: 'unbound', name: 'unbound', description: 'Unbound DNS', running: 1, locked: 0 }, { id: 'suricata', name: 'suricata', description: 'IDS', running: 0, locked: 0 }] },
        'diagnostics/firewall/query_states': { total: 321, rows: [] },
        'firewall/filter/searchRule': { total: 1, rowCount: 1, rows: [{ uuid: RULE, enabled: '1', action: 'pass', interface: 'lan', protocol: 'TCP', source_net: 'any', destination_net: '10.0.0.0/8', destination_port: '443', description: 'web' }] },
        'kea/leases4/search': { rows: [{ address: '192.168.1.50', hwaddr: 'aa:bb:cc:dd:ee:ff', hostname: 'pc1' }] },
        'wireguard/service/show': { rows: [] },
      };
      if (path.startsWith('firewall/filter/toggleRule/')) return send(200, { result: path.endsWith('/0') ? 'Disabled' : 'Enabled', changed: true });
      if (path === 'firewall/filter/apply') return send(200, { status: 'OK' });
      if (/^core\/service\/(start|stop|restart)\//.test(path) || path === 'core/system/reboot') return send(200, { response: 'OK' });
      if (path === 'firewall/filter/addRule') return send(200, body.includes('"description":"bad"') ? { result: 'failed', validations: { 'rule.source_net': 'invalid' } } : { result: 'saved', uuid: RULE });
      if (packages) {
        R['core/firmware/info'] = { package: packages.map((name) => ({ name, installed: '1' })) };
        R['haproxy/service/status'] = { status: 'running' };
        R['haproxy/settings/searchServers'] = { rows: [{ uuid: SRV, enabled: '1', name: 'web1', address: '10.0.0.5', port: '8080', weight: '10', mode: 'active' }] };
        R['haproxy/settings/searchFrontends'] = { rows: [{ uuid: SRV, enabled: '1', name: 'fe', bind: '0.0.0.0:443', mode: 'http' }] };
        R['haproxy/service/configtest'] = { result: configtest };
        R['haproxy/settings/searchBackends'] = { rows: [] };
        R['nginx/service/status'] = { status: 'stopped' };
        R['acmeclient/certificates/searchCertificate'] = { rows: certs ?? [] };
      }
      if (path === 'haproxy/settings/addServer') return send(200, body.includes('"address":"bad.host"') ? { result: 'failed', validations: { 'server.address': 'invalide' } } : { result: 'saved', uuid: SRV });
      if (path.startsWith('haproxy/settings/delServer/')) return send(200, { result: 'deleted' });
      if (/^haproxy\/settings\/(toggle|set)Server\//.test(path)) return send(200, { result: 'Enabled', changed: true });
      if (path === 'haproxy/service/reconfigure' || path === 'nginx/service/reconfigure') return send(200, { status: 'ok' });
      if (path.startsWith('acmeclient/certificates/signCertificate/')) return send(200, { status: 'ok' });
      if (R[path]) return send(200, R[path]);
      send(404, { status: 404 });
    });
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }));
  return { port: s.address().port, calls };
}

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  const mk = async (name, port, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'opnsense', name, config: { instanceName: name, host: '127.0.0.1', port, apiKey: KEY, apiSecret: SECRET, ignoreSslErrors: true, pollingIntervalSec: 10, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/opnsense/instances/${inst.id}${path}`, headers, payload });
  return { app, repos, admin, viewer, mk, client, call };
}
const out = (r) => JSON.parse(r.content[0].text);

test('collecteurs : normalisation des réponses OPNsense', () => {
  assert.equal(C.parseUptime('2 days, 03:04:05'), 2 * 86400 + 3 * 3600 + 4 * 60 + 5);
  const g = C.normGateways({ items: [{ name: 'a', status: 'down', delay: '~' }, { name: 'b', status: 'delay' }, { name: 'c', status: 'none', delay: '1.5 ms', loss: '0.0 %' }] });
  assert.deepEqual(g.map((x) => x.health), ['down', 'latency', 'ok']);
  assert.equal(g[2].rttMs, 1.5);
  const prev = C.counterSnapshot([{ id: 'wan', rxBytes: 1000, txBytes: 0, rxPkts: 0, txPkts: 0 }], 0);
  const [i] = C.withRates([{ id: 'wan', rxBytes: 1000 + 125_000, txBytes: 0, rxPkts: 100, txPkts: 0 }], prev, 1000);
  assert.equal(i.rxBps, 1_000_000); assert.equal(i.rxPps, 100);
  const [reset] = C.withRates([{ id: 'wan', rxBytes: 5, txBytes: 0, rxPkts: 0, txPkts: 0 }], prev, 1000); // compteur remis à zéro
  assert.equal(reset.rxBps, null);
  assert.equal(C.normRule({ uuid: 'u', enabled: '0', source_net: '10.0.0.0/8', destination_port: '80', ipprotocol: 'inet6' }).ipprotocol, 'inet6');
});

test('actions : entrées validées avant tout appel OPNsense', async () => {
  const api = { post: async () => assert.fail('aucun appel attendu'), get: async () => assert.fail('aucun appel attendu') };
  await assert.rejects(A.toggleRule(api, '../../core/system/reboot', true), { code: 'invalid_input' });
  await assert.rejects(A.serviceAction(api, 'unbound/../x', 'restart'), { code: 'invalid_input' });
  await assert.rejects(A.serviceAction(api, 'unbound', 'poweroff'), { code: 'invalid_input' });
  await assert.rejects(A.reboot(api, 'yes'), { code: 'confirmation_required' });
  assert.throws(() => A.buildAlias({ name: 'bad name', type: 'host' }), { code: 'invalid_input' });
  assert.throws(() => A.buildRule({ interface: 'lan', description: 'a\nb' }), { code: 'invalid_input' });
});

test('manifeste valide, outils MCP ; une clé lecture seule ne voit que les outils readOnly', async () => {
  const { app, admin, client } = await setup();
  const mods = (await app.inject({ url: '/api/modules', headers: admin })).json();
  assert.equal(mods.find((m) => m.id === 'opnsense')?.status, 'loaded', mods.find((m) => m.id === 'opnsense')?.error);
  const names = (await (await client()).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('opnsense_')).sort();
  assert.deepEqual(names, ['opnsense_acme_create_certificate', 'opnsense_acme_renew_certificate', 'opnsense_check_for_updates', 'opnsense_get_proxy_and_ssl_status', 'opnsense_get_system_status', 'opnsense_get_topology_facts', 'opnsense_get_update_status', 'opnsense_haproxy_publish_service', 'opnsense_haproxy_toggle_server', 'opnsense_install_updates', 'opnsense_list_dhcp_leases', 'opnsense_list_firewall_rules', 'opnsense_manage_service', 'opnsense_nginx_upsert_server', 'opnsense_toggle_firewall_rule']);
  const ro = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json().key;
  const roNames = (await (await client(ro)).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('opnsense_')).sort();
  assert.deepEqual(roNames, ['opnsense_check_for_updates', 'opnsense_get_proxy_and_ssl_status', 'opnsense_get_system_status', 'opnsense_get_topology_facts', 'opnsense_get_update_status', 'opnsense_list_dhcp_leases', 'opnsense_list_firewall_rules']);
});

test('test-connection : succès, secret erroné, secrets masqués réutilisés ; jamais de secret en réponse', async () => {
  const { app, admin, viewer, mk } = await setup();
  const fw = await fakeOpnsense();
  const body = { host: '127.0.0.1', port: fw.port, apiKey: KEY, apiSecret: SECRET, ignoreSslErrors: true };
  const post = (headers, payload) => app.inject({ method: 'POST', url: '/api/modules/opnsense/test-connection', headers, payload });
  assert.deepEqual((await post(admin, body)).json(), { ok: true, version: '24.7.5' });
  assert.deepEqual((await post(admin, { ...body, apiKey: 'nope' })).json(), { ok: false, error: 'AUTH' });
  assert.equal((await post(viewer, body)).statusCode, 403);
  const inst = await mk('fw', fw.port);
  assert.equal((await post(admin, { ...body, apiKey: '********', apiSecret: '********', instanceId: inst.id })).json().ok, true);
  const got = (await app.inject({ url: `/api/instances/${inst.id}`, headers: admin })).body;
  assert.ok(!got.includes(SECRET) && !got.includes(KEY), 'secrets masqués dans GET');
  const tls = await post(admin, { ...body, ignoreSslErrors: false });
  assert.deepEqual(tls.json(), { ok: false, error: 'TLS' });
});

test('collecte : snapshot normalisé, débit WAN au 2e passage, événements sans secret, aucune erreur de lecture seule', async () => {
  const { app, repos, admin, viewer, mk, call } = await setup();
  const fw = await fakeOpnsense();
  const inst = await mk('fw', fw.port);
  const r1 = (await call(inst, 'POST', '/refresh')).json();
  assert.equal(r1.status, 'ok');
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await call(inst, 'POST', '/refresh')).statusCode, 200);
  const { snapshot: s } = (await call(inst, 'GET', '/latest')).json();
  assert.equal(s.system.version, '24.7.5'); assert.equal(s.system.cpuPct, 5); assert.equal(s.system.mem.pct, 25); assert.equal(s.system.uptimeSec, 2 * 86400 + 11045);
  assert.equal(s.system.disk.pct, 12); assert.equal(s.system.tempC, 41.5); assert.equal(s.system.firmware.updates, 2);
  assert.equal(s.gateways[0].health, 'ok'); assert.equal(s.gateways[0].rttMs, 4.2);
  assert.equal(s.wan.id, 'wan'); assert.ok(s.wan.rxBps > 0 && s.wan.txBps > 0, `débit calculé (${s.wan.rxBps})`);
  assert.equal(s.pf.states, 321); assert.equal(s.counts.rules, 1); assert.equal(s.counts.leases, 1);
  assert.deepEqual(s.services.map((x) => x.running), [true, false]);
  const hist = (await call(inst, 'GET', '/history')).json().samples;
  assert.equal(hist.length, 2);
  assert.ok(!JSON.stringify([s, hist, repos.events._all]).includes(SECRET));
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);
});

test('règles : toggle + apply, validation, rôle, reboot confirmé, service', async () => {
  const { mk, call, viewer } = await setup();
  const fw = await fakeOpnsense();
  const inst = await mk('fw', fw.port);
  const rules = (await call(inst, 'GET', '/rules')).json();
  assert.equal(rules.rows[0].uuid, RULE); assert.equal(rules.rows[0].destinationPort, '443');
  assert.equal((await call(inst, 'POST', `/rules/${RULE}/toggle`, undefined, { enabled: false })).json().enabled, false);
  assert.ok(fw.calls.some((c) => c.path === `firewall/filter/toggleRule/${RULE}/0`));
  assert.equal((await call(inst, 'GET', '/latest')).json().pendingChanges, true);
  assert.equal((await call(inst, 'POST', '/rules/apply')).statusCode, 200);
  assert.equal((await call(inst, 'GET', '/latest')).json().pendingChanges, false);
  assert.equal((await call(inst, 'POST', '/rules/not-a-uuid/toggle', undefined, { enabled: true })).statusCode, 400);
  assert.equal((await call(inst, 'POST', `/rules/${RULE}/toggle`, viewer, { enabled: true })).statusCode, 403);
  const bad = await call(inst, 'POST', '/rules', undefined, { interface: 'lan', description: 'bad' });
  assert.equal(bad.statusCode, 422);
  assert.equal((await call(inst, 'POST', '/rules', undefined, { interface: 'lan; drop', description: 'x' })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/reboot', undefined, { confirm: 'no' })).statusCode, 400);
  assert.ok(!fw.calls.some((c) => c.path === 'core/system/reboot'));
  assert.equal((await call(inst, 'POST', '/reboot', undefined, { confirm: 'REBOOT' })).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/services/unbound/restart')).statusCode, 200);
  assert.ok(fw.calls.some((c) => c.path === 'core/service/restart/unbound'));
  assert.equal((await call(inst, 'POST', '/services/unbound/halt')).statusCode, 400);
});

test('MCP : état, règles, baux, toggle (apply), service ; arguments invalides refusés ; actions auditées', async () => {
  const { mk, client, repos } = await setup();
  const fw = await fakeOpnsense();
  const inst = await mk('fw', fw.port);
  const c = await client();
  const st = out(await c.callTool({ name: 'opnsense_get_system_status', arguments: { instanceId: inst.id } }));
  assert.equal(st.system.version, '24.7.5'); assert.equal(st.gateways.length, 1);
  assert.ok(!JSON.stringify(st).includes(SECRET));
  assert.equal(out(await c.callTool({ name: 'opnsense_list_firewall_rules', arguments: { instanceId: inst.id } })).rows.length, 1);
  assert.equal(out(await c.callTool({ name: 'opnsense_list_dhcp_leases', arguments: { instanceId: inst.id } })).leases[0].hostname, 'pc1');
  const t = out(await c.callTool({ name: 'opnsense_toggle_firewall_rule', arguments: { instanceId: inst.id, uuid: RULE, enabled: true } }));
  assert.deepEqual({ enabled: t.enabled, applied: t.applied }, { enabled: true, applied: true });
  const paths = fw.calls.map((x) => x.path);
  assert.ok(paths.indexOf('firewall/filter/apply') > paths.indexOf(`firewall/filter/toggleRule/${RULE}/1`));
  assert.equal(out(await c.callTool({ name: 'opnsense_manage_service', arguments: { instanceId: inst.id, service: 'suricata', action: 'start' } })).action, 'start');
  const badCall = await c.callTool({ name: 'opnsense_manage_service', arguments: { instanceId: inst.id, service: '../x', action: 'start' } }).catch((e) => ({ isError: true, e }));
  assert.equal(badCall.isError, true);
  assert.ok(repos.events._all.some((e) => e.type === 'core.mcp.audit'));
  assert.ok(repos.events._all.some((e) => e.type === 'opnsense.action'));
});

test('cible injoignable : « degraded » puis « down » (résultat, pas exception), rétablissement signalé', async () => {
  const { mk, call, repos } = await setup();
  const dead = await new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const inst = await mk('dead', dead);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  const downs = repos.events._all.filter((e) => e.type === 'opnsense.down');
  assert.equal(downs.length, 1); assert.equal(downs[0].payload.error, 'CONNECT');
});

test('mauvaise clé d\'API : état « down » avec le code AUTH, sans fuite du secret', async () => {
  const { mk, call, repos } = await setup();
  const fw = await fakeOpnsense({ validKey: 'other' });
  const inst = await mk('badkey', fw.port);
  await call(inst, 'POST', '/refresh'); await call(inst, 'POST', '/refresh');
  const { snapshot } = (await call(inst, 'GET', '/latest')).json();
  assert.equal(snapshot.status, 'down'); assert.equal(snapshot.error, 'AUTH');
  assert.ok(!JSON.stringify(repos.events._all).includes(SECRET));
});

const days = (n) => String(Math.floor((Date.now() - (90 - n) * 86_400_000 + 3_600_000) / 1000)); // émis il y a (90 - n) j → n jours restants (CA à 90 j)
const acmeCert = (over = {}) => ({ uuid: CRT, enabled: '1', name: 'a.example.org', altNames: 'b.example.org,c.example.org', ca: 'letsencrypt', validationMethod: 'http01', statusCode: '200', lastUpdate: days(40), ...over });

test('plugins : détection exacte, flags conservés si la détection échoue', async () => {
  assert.deepEqual(P.parseCapabilities({ package: [{ name: 'os-haproxy', installed: '1' }, { name: 'os-nginx', installed: '0' }, { name: 'os-acme-client-devel', installed: '1' }] }), { haproxy: true, nginx: false, acme: false });
  assert.deepEqual(P.parseCapabilities({ plugin: [{ name: 'os-acme-client', installed: '1' }] }), { haproxy: false, nginx: false, acme: true });
  assert.deepEqual(P.parseCapabilities({}), { haproxy: false, nginx: false, acme: false });
  const st = { caps: { haproxy: true, nginx: false, acme: false, at: 0 } };
  await P.refreshCapabilities({ get: async () => { throw Object.assign(new Error('x'), { code: 'TIMEOUT' }); } }, st, { now: 10 * 60_000 + 1 });
  assert.equal(st.caps.haproxy, true);
});

test('ACME : jours restants, seuils 14 j / 3 j, résolution par nom commun', async () => {
  const c = Acme.normCertificate({ ...acmeCert(), lastUpdate: days(10) });
  assert.equal(c.daysLeft, 10); assert.equal(Acme.expiryLevel(c), 'warning'); assert.equal(c.challenge, 'HTTP-01'); assert.deepEqual(c.altNames, ['b.example.org', 'c.example.org']);
  assert.equal(Acme.expiryLevel(Acme.normCertificate({ ...acmeCert(), lastUpdate: days(2) })), 'critical');
  assert.equal(Acme.expiryLevel(Acme.normCertificate({ ...acmeCert(), lastUpdate: days(40) })), null);
  assert.equal(Acme.expiryLevel(Acme.normCertificate({ ...acmeCert({ enabled: '0' }), lastUpdate: days(1) })), null);
  const api = { post: async () => ({ rows: [acmeCert(), acmeCert({ uuid: SRV, name: 'dup' }), acmeCert({ uuid: RULE, name: 'dup' })] }) };
  assert.equal(await Acme.resolveCertificate(api, { commonName: 'a.example.org' }), CRT);
  await assert.rejects(Acme.resolveCertificate(api, { commonName: 'dup' }), { code: 'AMBIGUOUS' });
  await assert.rejects(Acme.resolveCertificate(api, { certificateUuid: CRT, commonName: 'x' }), { code: 'invalid_input' });
});

test('HAProxy : configtest en échec ⇒ reconfigure jamais appelé ; entrées validées', async () => {
  const calls = [];
  const api = (text) => ({ get: async (p) => { calls.push(p); return { result: text }; }, post: async (p) => { calls.push(p); return {}; } });
  await assert.rejects(Haproxy.applyHaproxy(api('[ALERT] parsing error in backend')), { code: 'CONFIGTEST_FAILED' });
  assert.ok(!calls.includes('haproxy/service/reconfigure'));
  assert.deepEqual(await Haproxy.applyHaproxy(api('Configuration file is valid')), { applied: true, configtest: 'ok' });
  assert.ok(calls.includes('haproxy/service/reconfigure'));
  assert.throws(() => Haproxy.buildServerPatch({ mode: 'maintenance' }), { code: 'invalid_input' });
  assert.throws(() => Haproxy.buildServerPatch({ port: 70000 }), { code: 'invalid_input' });
  assert.throws(() => Haproxy.buildServerPatch({ address: '10.0.0.1/../x' }), { code: 'invalid_input' });
  assert.throws(() => Haproxy.buildServerPatch({}), { code: 'invalid_input' });
});

test('collecte : sans plugin aucun appel /haproxy /nginx /acmeclient ; avec plugins onglets, alertes, outils MCP', async () => {
  const { mk, call, viewer, client, repos } = await setup();
  const none = await fakeOpnsense();
  const plain = await mk('plain', none.port);
  const snap0 = (await call(plain, 'POST', '/refresh')).json().snapshot;
  assert.deepEqual(snap0.capabilities, { haproxy: false, nginx: false, acme: false });
  assert.ok(!none.calls.some((x) => /^(haproxy|nginx|acmeclient)\//.test(x.path)));
  assert.equal((await call(plain, 'GET', '/haproxy/servers')).statusCode, 404);

  const fw = await fakeOpnsense({ packages: ['os-haproxy', 'os-acme-client', 'os-nginx'], certs: [acmeCert({ lastUpdate: days(10) })] });
  const inst = await mk('proxy', fw.port);
  const snap = (await call(inst, 'POST', '/refresh')).json().snapshot;
  assert.deepEqual(snap.capabilities, { haproxy: true, nginx: true, acme: true });
  assert.equal(snap.proxy.haproxy.status, 'running'); assert.equal(snap.proxy.nginx.status, 'stopped');
  assert.equal(snap.proxy.acme.expiringSoon, 1); assert.equal(snap.proxy.acme.minDaysLeft, 10);
  assert.equal((await call(inst, 'GET', '/haproxy/servers')).json().servers[0].name, 'web1');
  assert.equal((await call(inst, 'POST', `/haproxy/servers/${SRV}/toggle`, viewer, { enabled: false })).statusCode, 403);
  assert.equal((await call(inst, 'PUT', `/haproxy/servers/${SRV}`, undefined, { mode: 'bogus' })).statusCode, 400);

  const c = await client();
  const status = out(await c.callTool({ name: 'opnsense_get_proxy_and_ssl_status', arguments: { instanceId: inst.id } }));
  assert.equal(status.plugins['os-haproxy'], true); assert.equal(status.acme.certificates[0].daysLeft, 10);
  const t = out(await c.callTool({ name: 'opnsense_haproxy_toggle_server', arguments: { instanceId: inst.id, serverUuid: SRV, enabled: false, mode: 'backup' } }));
  assert.equal(t.applied, true);
  const paths = fw.calls.map((x) => x.path);
  assert.ok(paths.indexOf('haproxy/service/reconfigure') > paths.indexOf('haproxy/service/configtest'));
  const r = out(await c.callTool({ name: 'opnsense_acme_renew_certificate', arguments: { instanceId: inst.id, commonName: 'a.example.org' } }));
  assert.equal(r.uuid, CRT);
  assert.ok(fw.calls.some((x) => x.path === `acmeclient/certificates/signCertificate/${CRT}`));
  assert.ok(repos.events._all.some((e) => e.type === 'opnsense.action'));
});

test('HAProxy via HTTP : configtest invalide ⇒ 422 et pas de reconfigure', async () => {
  const { mk, call } = await setup();
  const fw = await fakeOpnsense({ packages: ['os-haproxy'], configtest: '[ALERT] bad' });
  const inst = await mk('hp', fw.port);
  await call(inst, 'POST', '/refresh');
  assert.equal((await call(inst, 'POST', '/haproxy/apply')).statusCode, 422);
  assert.ok(!fw.calls.some((x) => x.path === 'haproxy/service/reconfigure'));
});

test('CRUD via HTTP : création/suppression validées, 422 avec détail OPNsense, viewer 403, plugin absent 404, nginx arrêté 502, outils MCP de configuration', async () => {
  const { mk, call, viewer, client, repos } = await setup();
  const fw = await fakeOpnsense({ packages: ['os-haproxy', 'os-nginx'] });
  const inst = await mk('crud', fw.port);
  await call(inst, 'POST', '/refresh');
  const good = { name: 'web2', address: '10.0.0.7', port: 8080 };
  const r = await call(inst, 'POST', '/haproxy/servers', undefined, good);
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().uuid, SRV);
  assert.deepEqual(fw.calls.find((x) => x.path === 'haproxy/settings/addServer').body, { server: { enabled: '1', name: 'web2', address: '10.0.0.7', port: '8080', mode: 'active' } });
  assert.equal((await call(inst, 'POST', '/haproxy/servers', undefined, { ...good, port: 0 })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/haproxy/servers', undefined, { ...good, inconnu: 1 })).statusCode, 400);
  const v = await call(inst, 'POST', '/haproxy/servers', undefined, { ...good, address: 'bad.host' });
  assert.equal(v.statusCode, 422);assert.ok(JSON.stringify(v.json()).includes('address: invalide'));
  assert.equal((await call(inst, 'POST', '/haproxy/servers', viewer, good)).statusCode, 403);
  assert.equal((await call(inst, 'DELETE', `/haproxy/servers/${SRV}`)).statusCode, 200);
  assert.ok(fw.calls.some((x) => x.path === `haproxy/settings/delServer/${SRV}`));
  assert.equal((await call(inst, 'DELETE', '/haproxy/servers/pas-un-uuid')).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/acme/accounts', undefined, { name: 'a', email: 'a@b.co' })).statusCode, 404); // os-acme-client non détecté
  assert.equal((await call(inst, 'POST', '/nginx/apply')).statusCode, 502); // démon « stopped » après reconfigure
  const audits = repos.events._all.filter((e) => e.type === 'opnsense.action');
  assert.ok(audits.length >= 2 && !JSON.stringify(audits).includes('10.0.0.7') && !JSON.stringify(audits).includes(SECRET));
  const c = await client();
  const names = (await c.listTools()).tools.filter((t) => ['opnsense_haproxy_publish_service', 'opnsense_acme_create_certificate', 'opnsense_nginx_upsert_server'].includes(t.name));
  assert.equal(names.length, 3);
  const bad = await c.callTool({ name: 'opnsense_haproxy_publish_service', arguments: { instanceId: inst.id, domain: 'a.example.org', backendIp: '10.0.0.1', backendPort: 99999, frontendUuid: SRV } });
  assert.equal(bad.isError, true);
});

// ── Mises à jour du firmware ──────────────────────────────────────────────────────────────────
// Forme renvoyée par les OPNsense actuels : pas de compteur `updates`, les paquets sont dans `all_packages`.
const fwUpdates = () => ({
  status: 'update', status_msg: 'There are 2 updates available', needs_reboot: '1', last_check: 'Thu Dec 17 08:00:00 2026',
  product: { product_version: '26.7.1', product_check: {} },
  all_packages: { opnsense: { name: 'opnsense', old: '26.7.1', new: '26.7.2', reason: 'upgrade' }, curl: { name: 'curl', old: 'N/A', new: '8.20', reason: 'new' } },
});

test('firmware : normalisation des états OPNsense', () => {
  const u = F.normFirmware(fwUpdates());
  assert.deepEqual([u.state, u.version, u.updates, u.needsReboot], ['updates', '26.7.1', 2, true]);
  assert.deepEqual(u.packages[0], { name: 'opnsense', current: '26.7.1', next: '26.7.2', reason: 'upgrade' });
  assert.deepEqual(C.normSystem({ firmware: fwUpdates() }).firmware, { status: 'update', state: 'updates', updates: 2, needsReboot: true });
  const cache = { slow: {}, snapshot: { system: { firmware: { state: 'updates', updates: 2 } } } };
  F.syncSnapshot(cache, u); assert.ok(cache.slow, 'état identique : cache conservé');
  F.syncSnapshot(cache, F.normFirmware({ status: 'none', last_check: 'x' })); assert.equal(cache.slow, null, 'état changé : relecture');
  assert.equal(F.normFirmware({ status: 'none', product: { product_check: null } }).state, 'unknown');
  assert.equal(F.normFirmware({ status: 'none', last_check: 'x', all_packages: {} }).state, 'up_to_date');
  assert.equal(F.normFirmware({ status: 'error', status_msg: 'mirror' }).state, 'error');
  const m = F.normFirmware({ status: 'upgrade', last_check: 'x', product: { product_version: '26.1.9' }, upgrade_major_version: '26.7', all_packages: {} });
  assert.deepEqual([m.state, m.updates, m.majorVersion], ['major_only', 0, '26.7']);
});

test('firmware : lancement refusé sans mise à jour mineure, pendant une opération, ou si OPNsense refuse', async () => {
  const api = (status, running = 'ready', accept = 'ok') => {
    const posts = [];
    return { posts, get: async (p) => (p === 'core/firmware/running' ? { status: running } : status), post: async (p) => { posts.push(p); return { status: accept }; } };
  };
  for (const [status, running, code] of [
    [fwUpdates(), 'busy', 'BUSY'], [{ status: 'none' }, 'ready', 'CHECK_REQUIRED'], [{ status: 'none', last_check: 'x' }, 'ready', 'NO_UPDATES'],
    [{ status: 'upgrade' }, 'ready', 'MAJOR_ONLY'], [{ status: 'error' }, 'ready', 'CHECK_FAILED'],
  ]) {
    const a = api(status, running);
    await assert.rejects(F.startUpdate(a), { code });
    assert.deepEqual(a.posts, [], code);
  }
  await assert.rejects(F.startUpdate(api(fwUpdates(), 'ready', 'failure')), { code: 'REFUSED' });
  const ok = api(fwUpdates());
  assert.equal((await F.startUpdate(ok)).updates, 2);
  assert.deepEqual(ok.posts, ['core/firmware/update']);
});

test('firmware via HTTP : état, confirmation, rôle, progression, conflit', async () => {
  const { mk, call, viewer } = await setup();
  const firmware = { status: fwUpdates(), log: 'Fetching packages...' };
  const fw = await fakeOpnsense({ firmware });
  const inst = await mk('fw', fw.port);
  const st = (await call(inst, 'GET', '/firmware', viewer)).json();
  assert.equal(st.state, 'updates'); assert.equal(st.packages.length, 2);
  assert.equal((await call(inst, 'POST', '/firmware/update', viewer, { confirm: 'UPDATE' })).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/firmware/progress', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'POST', '/firmware/update', undefined, { confirm: 'yes' })).statusCode, 400);
  assert.ok(!fw.calls.some((c) => c.path === 'core/firmware/update'));
  assert.equal((await call(inst, 'POST', '/firmware/check')).statusCode, 200);
  assert.equal((await call(inst, 'POST', '/firmware/update', undefined, { confirm: 'UPDATE' })).statusCode, 200);
  assert.equal(fw.calls.filter((c) => c.path === 'core/firmware/update').length, 1);
  firmware.running = 'busy';
  assert.deepEqual((await call(inst, 'GET', '/firmware/progress')).json(), { busy: true, status: 'running', log: 'Fetching packages...' });
  assert.equal((await call(inst, 'POST', '/firmware/update', undefined, { confirm: 'UPDATE' })).statusCode, 409);
  assert.equal(fw.calls.filter((c) => c.path === 'core/firmware/update').length, 1);
});

test('firmware via MCP : état sans journal, vérification, installation auditée', async () => {
  const { mk, client, repos } = await setup();
  const firmware = { status: fwUpdates(), log: 'mirror https://secret-subscription.example' };
  const fw = await fakeOpnsense({ firmware });
  const inst = await mk('fw', fw.port);
  const c = await client();
  const call = (name) => c.callTool({ name, arguments: { instanceId: inst.id } });
  const st = out(await call('opnsense_get_update_status'));
  assert.deepEqual([st.state, st.updates, st.operation], ['updates', 2, { busy: false, status: 'running' }]);
  assert.ok(!JSON.stringify(st).includes('secret-subscription'));
  assert.equal(out(await call('opnsense_check_for_updates')).started, true);
  assert.equal(out(await call('opnsense_install_updates')).started, true);
  assert.deepEqual(fw.calls.filter((x) => x.method === 'POST').map((x) => x.path), ['core/firmware/check', 'core/firmware/update']);
  assert.ok(repos.events._all.some((e) => e.type === 'opnsense.action' && e.payload.action === 'mcp.firmware.update'));
  firmware.running = 'busy';
  const busy = await call('opnsense_install_updates').catch((e) => ({ isError: true, e }));
  assert.equal(busy.isError, true);
});
