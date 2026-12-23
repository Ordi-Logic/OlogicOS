// Tests d'intégration des modules fournis (ping-monitor, system-health), chargés comme en production via le loader.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import { needs } from './test-module-paths.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

async function freePort() {
  return new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
}
async function httpServer(status = 200) {
  const s = http.createServer((_q, r) => { r.statusCode = status; r.end('ok'); });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }));
  return s.address().port;
}

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' }); // modules réels : MODULES_DIR par défaut
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  app.license.canAddInstance = async () => ({ ok: true, limit: -1, current: 0, edition: 'enterprise', state: 'active' }); // ces tests créent de nombreuses instances : quota Community hors sujet
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io');
  const viewer = await login('viewer@x.io');
  const mk = async (moduleId, name, cfg) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId, name, config: cfg } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  return { app, repos, admin, viewer, mk, client };
}
const out = (r) => JSON.parse(r.content[0].text);
const check = (c, id) => c.callTool({ name: 'ping_monitor_check_now', arguments: { instanceId: id } }).then(out);

test('les deux modules se chargent sans erreur, _template est ignoré', needs('ping-monitor'), async () => {
  const { app, admin } = await setup();
  const mods = (await app.inject({ url: '/api/modules', headers: admin })).json();
  const byId = Object.fromEntries(mods.map((m) => [m.id, m]));
  assert.equal(byId['ping-monitor']?.status, 'loaded', byId['ping-monitor']?.error);
  assert.equal(byId['system-health']?.status, 'loaded', byId['system-health']?.error);
  assert.equal(byId.template, undefined);
});

test('ping-monitor : HTTP ok, HTTP 5xx = down, TCP, panne puis rétablissement avec événements', needs('ping-monitor'), async () => {
  const { mk, client, repos } = await setup();
  const c = await client();
  const okPort = await httpServer(200);
  const badPort = await httpServer(503);

  const web = await mk('ping-monitor', 'web', { kind: 'http', host: '127.0.0.1', port: okPort, failThreshold: 1, warnMs: 5000 });
  const r1 = await check(c, web.id);
  assert.equal(r1.status, 'ok');
  assert.equal(r1.sample.ok, true);
  assert.ok(r1.sample.latencyMs >= 0);

  const bad = await mk('ping-monitor', 'bad', { kind: 'http', host: '127.0.0.1', port: badPort, failThreshold: 1 });
  const r2 = await check(c, bad.id);
  assert.equal(r2.status, 'down');
  assert.equal(r2.sample.error, 'http_503');

  const dead = await freePort();
  const tcp = await mk('ping-monitor', 'tcp', { kind: 'tcp', host: '127.0.0.1', port: dead, failThreshold: 1 });
  assert.equal((await check(c, tcp.id)).status, 'down');
  assert.equal((await check(c, tcp.id)).status, 'down'); // pas de second événement « down »
  const downs = repos.events._all.filter((e) => e.type === 'ping-monitor.down' && e.instanceId === tcp.id);
  assert.equal(downs.length, 1);
  assert.equal(downs[0].severity, 'warning');

  // La cible revient : on met un serveur TCP sur le même port.
  const srv = net.createServer((s) => s.end()).listen(dead, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  cleanups.push(() => new Promise((r) => srv.close(r)));
  assert.equal((await check(c, tcp.id)).status, 'ok');
  assert.equal(repos.events._all.filter((e) => e.type === 'ping-monitor.recovered' && e.instanceId === tcp.id).length, 1);
});

test('ping-monitor : failThreshold = 2 → « degraded » au 1er échec, « down » au 2e', needs('ping-monitor'), async () => {
  const { mk, client } = await setup();
  const c = await client();
  const i = await mk('ping-monitor', 'flaky', { kind: 'tcp', host: '127.0.0.1', port: await freePort(), failThreshold: 2 });
  assert.equal((await check(c, i.id)).status, 'degraded');
  assert.equal((await check(c, i.id)).status, 'down');
});

test('ping-monitor : latence au-dessus du seuil = degraded', needs('ping-monitor'), async () => {
  const { mk, client } = await setup();
  const port = await httpServer(200);
  const slow = await mk('ping-monitor', 'slow', { kind: 'http', host: '127.0.0.1', port, warnMs: 1 });
  const s = http.createServer((_q, r) => setTimeout(() => r.end('x'), 40));
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }));
  const i2 = await mk('ping-monitor', 'slow2', { kind: 'http', host: '127.0.0.1', port: s.address().port, warnMs: 5 });
  const c = await client();
  assert.equal((await check(c, i2.id)).status, 'degraded');
  assert.ok(slow);
});

test('ping-monitor : cible invalide / injection → invalid_target, aucun processus lancé', needs('ping-monitor'), async () => {
  const { mk, client } = await setup();
  const c = await client();
  for (const host of ['-c1', 'a b', '1.1.1.1;id', '$(id)', 'a/b', 'x\nHost: y']) {
    const i = await mk('ping-monitor', `evil-${Math.random().toString(36).slice(2, 7)}`, { kind: 'icmp', host, failThreshold: 1 });
    const r = await check(c, i.id);
    assert.equal(r.sample.error, 'invalid_target', host);
    assert.equal(r.status, 'down');
  }
  const noPort = await mk('ping-monitor', 'noport', { kind: 'tcp', host: '127.0.0.1', failThreshold: 1 });
  assert.equal((await check(c, noPort.id)).sample.error, 'port_required');
});

test('ping-monitor : statistiques, historique borné, outils MCP et clé en lecture seule', needs('ping-monitor'), async () => {
  const { app, mk, client, admin } = await setup();
  const port = await httpServer(200);
  const i = await mk('ping-monitor', 'stats', { kind: 'http', host: '127.0.0.1', port });
  const root = await client();
  for (let n = 0; n < 3; n++) await check(root, i.id);

  const st = out(await root.callTool({ name: 'ping_monitor_get_status', arguments: { instanceId: i.id } }));
  assert.equal(st.stats.count, 3);
  assert.equal(st.stats.uptimePct, 100);
  assert.equal(st.target.host, '127.0.0.1');
  const h = out(await root.callTool({ name: 'ping_monitor_get_history', arguments: { instanceId: i.id, limit: 2 } }));
  assert.equal(h.samples.length, 2);
  assert.ok(h.samples[0].ts >= h.samples[1].ts); // du plus récent au plus ancien
  const bad = await root.callTool({ name: 'ping_monitor_get_history', arguments: { instanceId: i.id, limit: 9999 } });
  assert.equal(bad.isError, true);

  // Clé dédiée en lecture seule : la vérification immédiate enregistre un résultat et peut déclencher une alerte, elle est refusée.
  const key = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json().key;
  const ro = await client(key);
  const names = (await ro.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('ping_monitor_get_status'));
  assert.ok(!names.includes('ping_monitor_check_now'));
  assert.ok((await ro.callTool({ name: 'ping_monitor_check_now', arguments: { instanceId: i.id } })).isError);
  assert.equal(out(await root.callTool({ name: 'ping_monitor_get_status', arguments: { instanceId: i.id } })).stats.count, 3); // aucune vérification enregistrée
});

test('routes REST des modules : JWT exigé, isolation entre modules', needs('ping-monitor'), async () => {
  const { app, mk, admin, viewer, client } = await setup();
  const port = await httpServer(200);
  const p = await mk('ping-monitor', 'r1', { kind: 'http', host: '127.0.0.1', port });
  const s = await mk('system-health', 'local', { diskPath: '/' });
  await check(await client(), p.id);

  assert.equal((await app.inject({ url: `/api/modules/ping-monitor/instances/${p.id}/latest` })).statusCode, 401);
  const ok = await app.inject({ url: `/api/modules/ping-monitor/instances/${p.id}/latest`, headers: admin });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().last.ok, true);
  assert.equal((await app.inject({ url: `/api/modules/ping-monitor/instances/${p.id}/history?limit=1`, headers: admin })).json().samples.length, 1);
  assert.equal((await app.inject({ url: `/api/modules/ping-monitor/instances/${s.id}/latest`, headers: admin })).statusCode, 404); // instance d'un autre module
  assert.equal((await app.inject({ url: `/api/modules/ping-monitor/instances/inexistante/latest`, headers: admin })).statusCode, 404);
  assert.equal((await app.inject({ url: `/api/modules/ping-monitor/instances/${p.id}/history?limit=0`, headers: admin })).statusCode, 400);

  // Vérification immédiate par REST : opérateur/admin seulement.
  const run = await app.inject({ method: 'POST', url: `/api/modules/ping-monitor/instances/${p.id}/check`, headers: admin });
  assert.equal(run.statusCode, 200, run.body);
  assert.equal(run.json().status, 'ok');
  assert.equal((await app.inject({ method: 'POST', url: `/api/modules/ping-monitor/instances/${p.id}/check` })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: `/api/modules/ping-monitor/instances/${p.id}/check`, headers: viewer })).statusCode, 403);
  await app.inject({ method: 'PATCH', url: `/api/instances/${p.id}`, headers: admin, payload: { enabled: false } });
  assert.equal((await app.inject({ method: 'POST', url: `/api/modules/ping-monitor/instances/${p.id}/check`, headers: admin })).statusCode, 409);
});

test('system-health : métriques via MCP et REST, seuils, chemin invalide', async () => {
  const { app, mk, client, admin, repos } = await setup();
  const c = await client();
  const s = await mk('system-health', 'root', { diskPath: '/' });
  const m = out(await c.callTool({ name: 'system_health_get_metrics', arguments: { instanceId: s.id } }));
  assert.ok(m.cpu.cores >= 1);
  assert.ok(m.memory.pct > 0 && m.memory.pct <= 100);
  assert.ok(m.disk.totalBytes > 0 && m.disk.path === '/');
  assert.ok(m.uptimeSec > 0);
  const rest = (await app.inject({ url: `/api/modules/system-health/instances/${s.id}/latest`, headers: admin })).json();
  assert.equal(rest.metrics.disk.path, '/');

  // Un chemin hors règles (« .. ») retombe sur « / » au lieu d'être lu.
  const evil = await mk('system-health', 'evil', { diskPath: '/etc/../root' });
  assert.equal(out(await c.callTool({ name: 'system_health_get_metrics', arguments: { instanceId: evil.id } })).disk.path, '/');

  // Seuil de mémoire à 1 % → dégradé + événement d'alerte (une seule fois), exécuté par le vrai job.
  const hot = await mk('system-health', 'hot', { diskPath: '/', memWarn: 1 });
  const entry = app.modules.registry.get('system-health');
  const inst = await app.modules.service.getDecrypted(hot.id);
  assert.equal((await entry.handlers.jobs.collect(inst, entry.ctx)).status, 'degraded');
  assert.equal((await entry.handlers.jobs.collect(inst, entry.ctx)).status, 'degraded');
  const alerts = repos.events._all.filter((e) => e.type === 'system-health.threshold' && e.instanceId === hot.id);
  assert.equal(alerts.length, 1);
  assert.deepEqual(alerts[0].payload.breaches.includes('mem'), true);
});

test('validation du manifeste : bornes des champs appliquées par le cœur', needs('ping-monitor'), async () => {
  const { app, admin } = await setup();
  const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'ping-monitor', name: 'x', config: { kind: 'ftp', host: 'h' } } });
  assert.equal(r.statusCode, 400);
  const r2 = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'ping-monitor', name: 'y', config: { kind: 'tcp', host: 'h', port: 70000 } } });
  assert.equal(r2.statusCode, 400);
});

test('export de configuration : admin seulement, sans aucun secret ni hash', needs('ping-monitor'), async () => {
  const { app, admin, viewer, mk } = await setup();
  await mk('ping-monitor', 'cible', { kind: 'tcp', host: '10.0.0.1', port: 22 });
  await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ci' } });
  assert.equal((await app.inject({ url: '/api/export' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/export', headers: viewer })).statusCode, 403);
  const r = await app.inject({ url: '/api/export', headers: admin });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-disposition'], /attachment; filename="ologicos-config-\d{4}-\d{2}-\d{2}\.json"/);
  const body = r.json();
  assert.equal(body.format, 'ologicos-config/1');
  assert.equal(body.instances.find((i) => i.name === 'cible').config.host, '10.0.0.1');
  assert.equal(body.mcpKeys[0].name, 'ci');
  assert.ok(!/keyHash|passwordHash|jmcp_[0-9a-f]{8}_/.test(r.body));
});
