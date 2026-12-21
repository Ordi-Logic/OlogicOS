import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import { createToolRuntime } from './mcp/runtime.js';
import { createIntegrations } from './integrations/index.js';
import { createMemoryIntegrationsRepo } from './integrations/repo.js';
import { migrateLegacyNotifications } from './integrations/migrate.js';

const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', LOGIN_RATE_LIMIT: '1000', MODULES_DIR: mkdtempSync(path.join(tmpdir(), 'mods-')), SCHEDULER_ENABLED: 'true', JITTER_MAX_MS: '1' });
const crypto = createCrypto({ masterKey: 'e'.repeat(64) });

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  for (const [email, role] of [['admin@x.io', 'admin'], ['op@x.io', 'operator'], ['view@x.io', 'viewer']]) await repos.users.create({ email, passwordHash: pw, role });
  const app = await buildServer({ withDb: false, repos, config, crypto });
  const tokens = {};
  for (const [k, email] of [['admin', 'admin@x.io'], ['op', 'op@x.io'], ['view', 'view@x.io']]) tokens[k] = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken;
  const call = (who, method, url, payload) => app.inject({ method, url, payload, headers: who ? { authorization: `Bearer ${tokens[who]}` } : {} });
  return { app, repos, call };
}

test('RBAC : routes d\'administration → admin uniquement ; options → admin + operator, sans configuration', async () => {
  const { app, call } = await setup();
  const routes = [['GET', '/api/system/integrations'], ['GET', '/api/system/integrations/drivers'], ['POST', '/api/system/integrations', { name: 'x', driver: 'discord' }], ['PATCH', '/api/system/integrations/x', { enabled: false }],
    ['DELETE', '/api/system/integrations/x'], ['POST', '/api/system/integrations/x/duplicate'], ['POST', '/api/system/integrations/x/test'], ['POST', '/api/system/integrations/x/default']];
  for (const [m, u, b] of routes) {
    assert.equal((await call(null, m, u, b)).statusCode, 401, `${m} ${u} anonyme`);
    for (const who of ['op', 'view']) assert.equal((await call(who, m, u, b)).statusCode, 403, `${m} ${u} ${who}`);
  }
  await call('admin', 'POST', '/api/system/integrations', { name: 'Hook', driver: 'discord', config: { webhookUrl: 'https://discord.com/api/webhooks/1/TOPSECRET' } });
  const opts = await call('op', 'GET', '/api/system/integrations/options');
  assert.equal(opts.statusCode, 200);
  assert.deepEqual(Object.keys(opts.json()[0]).sort(), ['category', 'driver', 'enabled', 'id', 'isDefault', 'name']);
  assert.equal((await call('view', 'GET', '/api/system/integrations/options')).statusCode, 403);
  assert.ok(!JSON.stringify(opts.json()).includes('TOPSECRET'));
  await app.close();
});

test('CRUD : secret masqué, PATCH avec masque = inchangé, duplication, défaut, audit sans secret', async () => {
  const { app, repos, call } = await setup();
  const c = await call('admin', 'POST', '/api/system/integrations', { name: 'Hook', driver: 'discord', config: { webhookUrl: 'https://discord.com/api/webhooks/1/TOPSECRET' } });
  assert.equal(c.statusCode, 201);
  const id = c.json().id;
  assert.equal(c.json().config.webhookUrl, '********');
  assert.ok(!(await call('admin', 'GET', '/api/system/integrations')).body.includes('TOPSECRET'));
  assert.equal((await call('admin', 'PATCH', `/api/system/integrations/${id}`, { config: { webhookUrl: '********' }, name: 'Renamed' })).json().name, 'Renamed');
  assert.equal((await call('admin', 'POST', '/api/system/integrations', { name: 'Bad', driver: 'discord', config: { webhookUrl: 'ftp://x' } })).statusCode, 400);
  const dup = (await call('admin', 'POST', `/api/system/integrations/${id}/duplicate`)).json();
  assert.equal(dup.enabled, false);
  assert.equal((await call('admin', 'POST', `/api/system/integrations/${dup.id}/default`)).statusCode, 409); // désactivée
  await call('admin', 'PATCH', `/api/system/integrations/${dup.id}`, { enabled: true });
  assert.equal((await call('admin', 'POST', `/api/system/integrations/${dup.id}/default`)).json().isDefault, true);
  assert.equal((await call('admin', 'GET', '/api/system/integrations?category=email')).json().length, 0);
  assert.equal((await call('admin', 'DELETE', `/api/system/integrations/${dup.id}`)).statusCode, 204);
  assert.equal((await call('admin', 'GET', '/api/system/integrations')).json().find((i) => i.id === id).isDefault, true);
  assert.equal((await call('admin', 'GET', '/api/system/integrations/nope/test')).statusCode, 404);
  assert.equal((await call('admin', 'POST', '/api/system/integrations/nope/test')).statusCode, 404);
  assert.ok(repos.audit._all.some((a) => a.action === 'integration.create'));
  assert.ok(!JSON.stringify(repos.audit._all).includes('TOPSECRET'));
  await app.close();
});

test('test réel d\'un webhook Discord (serveur local) + notify-test via l\'instance par défaut', async () => {
  const got = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { got.push(JSON.parse(b)); res.statusCode = 204; res.end(); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { app, call } = await setup();
  try {
    assert.equal((await call('admin', 'POST', '/api/system/notify-test')).json().code, 'NOT_CONFIGURED');
    const id = (await call('admin', 'POST', '/api/system/integrations', { name: 'Local', driver: 'discord', config: { webhookUrl: `http://127.0.0.1:${srv.address().port}/hook` } })).json().id;
    const t = (await call('admin', 'POST', `/api/system/integrations/${id}/test`)).json();
    assert.equal(t.ok, true); assert.ok(t.latencyMs >= 0);
    assert.equal(got[0].embeds[0].title, 'OlogicOS — test');
    assert.equal((await call('admin', 'POST', '/api/system/notify-test')).statusCode, 200);
    assert.equal(got.length, 2);
    assert.equal((await call('admin', 'GET', '/api/system/integrations')).json()[0].lastTest.ok, true);
  } finally { srv.close(); await app.close(); }
});

test('MCP cœur : list sans secret, send destructif (refusé en lecture seule, audité, limité), storage list', async () => {
  const events = [];
  const repo = createMemoryIntegrationsRepo();
  const sent = [];
  const hub = createIntegrations({ repo, crypto, connectors: { rest: { request: async (o) => { sent.push(o); return { ok: true, status: 204 }; } } }, bus: { emit() {} }, log: {} });
  await hub.service.create({ name: 'Alertes', driver: 'discord', config: { webhookUrl: 'https://discord.com/api/webhooks/1/TOPSECRET' } });
  const rt = createToolRuntime({ registry: new Map(), service: {}, repos: {}, bus: { emit: (e) => events.push(e) }, config: { mcpToolTimeoutMs: 5000 }, log: { error() {} }, getIntegrations: () => hub.service });
  const full = { type: 'api-key', name: 'k', modules: ['*'], readOnly: false }; const ro = { ...full, readOnly: true }; const limited = { ...full, modules: ['x'] };
  const tools = rt.describeTools(full).filter((t) => t.name.startsWith('core_') && !['core_get_scheduler_health', 'core_get_performance'].includes(t.name));
  assert.deepEqual(tools.map((t) => [t.name, t.readOnly, t.destructive]), [['core_list_integrations', true, false], ['core_send_notification', false, true], ['core_storage_list_files', true, false], ['core_get_license', true, false], ['core_list_satellite_deploy_targets', true, false], ['core_deploy_satellite', false, true], ['core_list_instance_deploy_targets', true, false], ['core_deploy_instance', false, true], ['core_check_system_updates', true, false], ['core_trigger_system_update', false, true], ['core_get_cluster_status', true, false], ['core_set_instance_placement', false, true], ['core_list_instance_alerts', true, false], ['core_configure_instance_alerts', false, true], ['core_generate_secret', true, false], ['core_get_module_provisioning', true, false], ['core_list_recipes', true, false], ['core_get_module_schema', true, false], ['core_create_instance', false, true]]);
  assert.ok(!rt.describeTools(ro).some((t) => t.name === 'core_send_notification'));
  const list = await rt.callTool(full, 'core_list_integrations', {});
  assert.equal(list.value[0].driver, 'discord'); assert.ok(!JSON.stringify(list).includes('TOPSECRET'));
  const denied = await rt.callTool(ro, 'core_send_notification', { title: 't', message: 'm' });
  assert.equal(denied.isError, true); assert.equal(sent.length, 0);
  assert.ok(events.some((e) => e.type === 'core.mcp.denied'));
  assert.equal((await rt.callTool(limited, 'core_send_notification', { title: 't', message: 'm' })).isError, true);
  const ok = await rt.callTool(full, 'core_send_notification', { title: 'Alerte', message: 'm', severity: 'warning' });
  assert.equal(ok.isError, false); assert.equal(sent.length, 1);
  assert.ok(events.some((e) => e.type === 'core.mcp.audit' && e.payload.tool === 'core_send_notification' && e.payload.destructive));
  assert.equal((await rt.callTool(full, 'core_send_notification', { title: 't', message: 'm', severity: 'nope' })).isError, true);
  let last; for (let i = 0; i < 10; i++) last = await rt.callTool(full, 'core_send_notification', { title: 't', message: 'm' });
  assert.match(last.message, /trop d'envois/);
  const st = await rt.callTool(full, 'core_storage_list_files', {});
  assert.equal(st.isError, true); assert.match(st.message, /NOT_CONFIGURED/);
});

test('migration : l\'ancien canal global devient une instance par défaut, idempotente', async () => {
  const hub = createIntegrations({ repo: createMemoryIntegrationsRepo(), crypto, connectors: { rest: {} }, bus: { emit() {} }, log: {} });
  const settings = { get: () => ({ notifications: { channel: 'gotify' } }), getNotificationUrl: () => 'http://gotify.lan/message?token=ABC' };
  const m = await migrateLegacyNotifications({ service: hub.service, settings });
  assert.equal(m.driver, 'gotify'); assert.equal(m.isDefault, true);
  assert.equal((await hub.service.getDecrypted(m.id)).config.token, 'ABC');
  assert.equal(await migrateLegacyNotifications({ service: hub.service, settings }), null);
});
