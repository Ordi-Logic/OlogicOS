// Module home-assistant chargé par le loader réel : routes, droits, MCP, job de supervision, secrets.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import { createConnectors } from './connectors/index.js';
import { supervise, sweep } from '../../../modules/home-assistant/backend/jobs.js';
import { sessionOf, closeAll } from '../../../modules/home-assistant/backend/state.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const TOKEN = 'HA-very-secret-token';
const cleanups = [];
afterEach(async () => { closeAll(); while (cleanups.length) await cleanups.pop()(); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return; await wait(15); } throw new Error('until: délai dépassé'); }

const st = (entity_id, state, attributes = {}) => ({ entity_id, state, attributes, last_changed: '2026-01-01T00:00:00Z' });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const freshWorld = () => ({
  states: [
    st('sensor.rack_power', '1.2', { unit_of_measurement: 'kW', device_class: 'power', friendly_name: 'Rack Power' }),
    st('sensor.ups_power', '150', { unit_of_measurement: 'W', device_class: 'power' }),
    st('sensor.bureau_temp', '21.5', { unit_of_measurement: '°C', device_class: 'temperature' }),
    st('binary_sensor.fuite_cave', 'on', { device_class: 'moisture', friendly_name: 'Fuite cave' }),
    st('binary_sensor.porte_garage', 'off', { device_class: 'garage_door' }),
    st('switch.bureau_lamp', 'off', { friendly_name: 'Lampe bureau' }),
    st('light.salon', 'on', { brightness: 200 }),
    st('camera.porche', 'idle', { friendly_name: 'Porche' }),
    st('device_tracker.phone', 'home'),
  ],
  areas: [{ area_id: 'office', name: 'Bureau' }], entities: [{ entity_id: 'switch.bureau_lamp', area_id: 'office' }], devices: [],
  calls: [], http: [], wsCalls: [], authOk: true,
});

/** Faux Home Assistant : HTTP + WebSocket sur le MÊME port, comme le vrai. */
async function fakeHa(world = freshWorld()) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    world.http.push({ method: req.method, path: url.pathname, auth: req.headers.authorization });
    const send = (code, data, type = 'application/json') => { res.statusCode = code; res.setHeader('content-type', type); res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, 'Unauthorized', 'text/plain');
    if (url.pathname === '/api/') return send(200, { message: 'API running.' });
    if (url.pathname === '/api/config') return send(200, { version: '2026.1.0', location_name: 'Maison', time_zone: 'America/Toronto' });
    if (url.pathname === '/api/states') return send(200, world.states);
    if (url.pathname.startsWith('/api/history/period/')) return send(200, [[{ state: '100', last_changed: '2026-01-01T00:00:00Z' }, { state: '300', last_changed: '2026-01-01T01:00:00Z' }]]);
    if (url.pathname.startsWith('/api/camera_proxy/')) return send(200, PNG, 'image/png');
    send(404, 'nf', 'text/plain');
  });
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  world.sockets = new Set();
  wss.on('connection', (s) => {
    world.sockets.add(s); s.on('close', () => world.sockets.delete(s));
    const send = (o) => s.send(JSON.stringify(o));
    s.send(JSON.stringify({ type: 'auth_required' }));
    s.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'auth') return m.access_token === TOKEN ? send({ type: 'auth_ok', ha_version: '2026.1.0' }) : send({ type: 'auth_invalid' });
      const ok = (result = null) => send({ id: m.id, type: 'result', success: true, result });
      if (m.type === 'subscribe_events') return ok();
      if (m.type === 'get_states') return ok(world.states);
      if (m.type === 'config/area_registry/list') return ok(world.areas);
      if (m.type === 'config/entity_registry/list') return ok(world.entities);
      if (m.type === 'config/device_registry/list') return ok(world.devices);
      if (m.type === 'ping') return send({ id: m.id, type: 'pong' });
      if (m.type === 'call_service') { world.wsCalls.push(m); return ok({}); }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { for (const s of world.sockets) s.terminate(); wss.close(); server.closeAllConnections?.(); server.close(r); }));
  return { port: server.address().port, world };
}

async function setup() {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'operator@x.io', passwordHash: pw, role: 'operator' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const operator = await login('operator@x.io'); const viewer = await login('viewer@x.io');
  const mk = async (name, port, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'home-assistant', name, config: { instanceName: name, baseUrl: `http://127.0.0.1:${port}`, accessToken: TOKEN, ignoreSslErrors: true, allowedDomains: 'sensor,binary_sensor,switch,light,camera', ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/home-assistant/instances/${inst.id}${path}`, headers, payload });
  const live = async (inst) => { await until(async () => (await call(inst, 'GET', '/state')).json().connection.state === 'live'); };
  return { app, repos, admin, operator, viewer, mk, client, call, live };
}
const out = (r) => JSON.parse(r.content[0].text);

test('manifeste chargé ; état, entités filtrées, pièces ; secret masqué', async () => {
  const { port } = await fakeHa();
  const { app, mk, call, live, admin, viewer, repos } = await setup();
  const mods = (await app.inject({ method: 'GET', url: '/api/modules', headers: admin })).json();
  const entry = (mods.modules ?? mods).find((m) => m.id === 'home-assistant' || m.moduleId === 'home-assistant');
  assert.ok(entry, 'module visible');
  assert.notEqual(entry.status, 'error', JSON.stringify(entry.error));
  const inst = await mk('HA-1', port);
  await live(inst);
  const s = (await call(inst, 'GET', '/state', viewer)).json();
  assert.deepEqual([s.connection.haVersion, s.connection.entities, s.areas], ['2026.1.0', 8, ['Bureau']]);
  const ents = (await call(inst, 'GET', '/entities?domain=switch', viewer)).json();
  assert.deepEqual(ents.items.map((e) => [e.entityId, e.area]), [['switch.bureau_lamp', 'Bureau']]);
  assert.equal((await call(inst, 'GET', '/entities?q=phone')).json().total, 0, 'device_tracker filtré');
  assert.equal((await app.inject({ method: 'GET', url: `/api/instances/${inst.id}`, headers: admin })).json().config.accessToken, '********');
  assert.equal((await app.inject({ method: 'GET', url: '/api/modules/home-assistant/instances/inconnue/state', headers: admin })).statusCode, 404);
  assert.equal(JSON.stringify(repos.events._all).includes(TOKEN), false);
});

test('épingles : droits, validation, ordre, suppression', async () => {
  const { port } = await fakeHa();
  const { mk, call, live, viewer, operator } = await setup();
  const inst = await mk('HA-1', port);
  await live(inst);
  const pin = (entityId, category = 'energy', label = '') => ({ entityId, category, label });
  assert.equal((await call(inst, 'POST', '/pins', viewer, pin('sensor.rack_power'))).statusCode, 403);
  assert.equal((await call(inst, 'POST', '/pins', operator, pin('sensor.nope'))).statusCode, 404);
  assert.equal((await call(inst, 'POST', '/pins', operator, pin('sensor.rack_power', 'bad'))).statusCode, 400);
  const a = await call(inst, 'POST', '/pins', operator, pin('sensor.rack_power', 'rack-power', 'Rack 42U'));
  assert.equal(a.statusCode, 200, a.body);
  await call(inst, 'POST', '/pins', operator, pin('switch.bureau_lamp', 'quick-actions'));
  let p = (await call(inst, 'GET', '/state', viewer)).json().pinned;
  assert.deepEqual(p.map((x) => [x.entityId, x.label, x.entity.state]), [['sensor.rack_power', 'Rack 42U', '1.2'], ['switch.bureau_lamp', '', 'off']]);
  assert.equal((await call(inst, 'PUT', '/pins/order', operator, { entityIds: ['switch.bureau_lamp'] })).statusCode, 400, 'permutation incomplète');
  p = (await call(inst, 'PUT', '/pins/order', operator, { entityIds: ['switch.bureau_lamp', 'sensor.rack_power'] })).json().pinned;
  assert.equal(p[0].entityId, 'switch.bureau_lamp');
  assert.equal((await call(inst, 'DELETE', '/pins/switch.bureau_lamp', viewer)).statusCode, 403);
  p = (await call(inst, 'DELETE', '/pins/switch.bureau_lamp', operator)).json().pinned;
  assert.deepEqual(p.map((x) => x.entityId), ['sensor.rack_power']);
});

test('appel de service : droits, liste blanche, WebSocket, audit sans secret', async () => {
  const { port, world } = await fakeHa();
  const { mk, call, live, viewer, operator, repos } = await setup();
  const inst = await mk('HA-1', port);
  await live(inst);
  const svc = (domain, service, headers, payload) => call(inst, 'POST', `/services/${domain}/${service}`, headers, payload);
  assert.equal((await svc('switch', 'turn_on', viewer, { entityId: 'switch.bureau_lamp' })).statusCode, 403);
  assert.equal((await svc('switch', 'turn_on', operator, { entityId: 'switch.bureau_lamp' })).statusCode, 200);
  assert.deepEqual([world.wsCalls[0].domain, world.wsCalls[0].service, world.wsCalls[0].target], ['switch', 'turn_on', { entity_id: 'switch.bureau_lamp' }]);
  assert.equal((await svc('light', 'turn_on', operator, { entityId: 'light.salon', data: { brightness_pct: 40 } })).statusCode, 200);
  assert.deepEqual(world.wsCalls.at(-1).service_data, { brightness_pct: 40 });
  assert.equal((await svc('light', 'turn_on', operator, { entityId: 'light.salon', data: { brightness_pct: 400 } })).statusCode, 400);
  assert.equal((await svc('switch', 'turn_on', operator, { entityId: 'switch.bureau_lamp', data: { x: 1 } })).statusCode, 400);
  assert.equal((await svc('lock', 'unlock', operator, { entityId: 'lock.porte' })).statusCode, 400);
  assert.equal((await svc('switch', 'toggle', operator, { entityId: 'switch.inconnu' })).statusCode, 404);
  assert.equal((await svc('switch', 'toggle', operator, { entityId: 'light.salon' })).statusCode, 400);
  await wait(30);
  const ev = repos.events._all.filter((e) => e.type === 'home-assistant.action');
  assert.ok(ev.some((e) => e.payload.action === 'service.sensitive' && e.payload.target === 'switch.turn_on:switch.bureau_lamp' && e.payload.result === 'ok'));
  assert.equal(JSON.stringify(ev).includes(TOKEN), false);
});

test('historique, snapshot caméra (JSON data-URI, jeton jamais exposé), test de connexion', async () => {
  const { port, world } = await fakeHa();
  const { mk, call, live, viewer, admin, operator, app } = await setup();
  const inst = await mk('HA-1', port);
  await live(inst);
  const h = (await call(inst, 'GET', '/history?entityId=sensor.rack_power&hours=6', viewer)).json();
  assert.deepEqual([h.numeric, h.points.map((p) => p.v), h.hours], [true, [100, 300], 6]);
  assert.equal((await call(inst, 'GET', '/history?entityId=sensor.nope', viewer)).statusCode, 404);
  assert.equal((await call(inst, 'GET', '/history?entityId=sensor.rack_power&hours=500', viewer)).statusCode, 400);
  assert.equal((await call(inst, 'GET', '/history?entityId=bad%20id', viewer)).statusCode, 400);
  const snap = await call(inst, 'GET', '/camera/camera.porche/snapshot', viewer);
  assert.equal(snap.statusCode, 200, snap.body);
  assert.ok(snap.json().dataUrl.startsWith('data:image/png;base64,'));
  assert.equal(snap.body.includes(TOKEN), false);
  assert.ok(world.http.some((c) => c.path === '/api/camera_proxy/camera.porche' && c.auth === `Bearer ${TOKEN}`));
  assert.equal((await call(inst, 'GET', '/camera/sensor.rack_power/snapshot', viewer)).statusCode, 400);
  assert.equal((await call(inst, 'GET', '/camera/camera.inconnue/snapshot', viewer)).statusCode, 404);
  // test de connexion : admin seul ; jeton masqué → réutilise l'instance, jamais vers une autre cible
  const url = `/api/modules/home-assistant/test-connection`;
  const body = { baseUrl: `http://127.0.0.1:${port}`, accessToken: '********', instanceId: inst.id };
  assert.equal((await app.inject({ method: 'POST', url, headers: operator, payload: body })).statusCode, 403);
  const ok = (await app.inject({ method: 'POST', url, headers: admin, payload: body })).json();
  assert.deepEqual([ok.ok, ok.version, ok.locationName, ok.timeZone, ok.entityCount], [true, '2026.1.0', 'Maison', 'America/Toronto', 9]);
  const other = (await app.inject({ method: 'POST', url, headers: admin, payload: { ...body, baseUrl: 'http://127.0.0.1:1' } })).json();
  assert.deepEqual([other.ok, other.error], [false, 'token_required']);
  const wrong = (await app.inject({ method: 'POST', url, headers: admin, payload: { baseUrl: body.baseUrl, accessToken: 'mauvais' } })).json();
  assert.deepEqual([wrong.ok, wrong.error], [false, 'AUTH']);
  assert.equal(JSON.stringify([ok, other, wrong]).includes(TOKEN), false);
});

test('MCP : outils, flags readOnly / destructive, résumé, recherche, historique, appel de service', async () => {
  const { port, world } = await fakeHa();
  const { mk, call, live, client, operator } = await setup();
  const inst = await mk('HA-1', port);
  await live(inst);
  await call(inst, 'POST', '/pins', operator, { entityId: 'sensor.rack_power', category: 'rack-power', label: 'Rack' });
  await call(inst, 'POST', '/pins', operator, { entityId: 'sensor.ups_power', category: 'energy' });
  await call(inst, 'POST', '/pins', operator, { entityId: 'sensor.bureau_temp', category: 'climate' });
  const c = await client();
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('home_assistant_'));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['home_assistant_call_service', 'home_assistant_get_entity_history', 'home_assistant_get_summary', 'home_assistant_search_entities']);
  const flags = Object.fromEntries(tools.map((t) => [t.name, [t.annotations?.readOnlyHint, t.annotations?.destructiveHint]]));
  assert.equal(flags.home_assistant_get_summary[0], true);
  assert.equal(flags.home_assistant_call_service[0] === true, false);
  assert.equal(flags.home_assistant_call_service[1], true);

  const sum = out(await c.callTool({ name: 'home_assistant_get_summary', arguments: { instanceId: inst.id } }));
  assert.equal(sum.power.watts, 1350, '1,2 kW + 150 W');
  assert.equal(sum.power.sensors, 2);
  assert.deepEqual(sum.temperatures.map((t) => [t.entityId, t.state]), [['sensor.bureau_temp', '21.5']]);
  assert.deepEqual(sum.alerts.map((a) => [a.entityId, a.deviceClass]), [['binary_sensor.fuite_cave', 'moisture']], 'fuite active seulement ; porte fermée ignorée');
  assert.equal(sum.pinned.length, 3);
  assert.equal(JSON.stringify(sum).includes(TOKEN), false);

  const se = out(await c.callTool({ name: 'home_assistant_search_entities', arguments: { instanceId: inst.id, query: 'bureau', limit: 5 } }));
  assert.deepEqual(se.entities.map((e) => e.entityId).sort(), ['sensor.bureau_temp', 'switch.bureau_lamp']);
  const hi = out(await c.callTool({ name: 'home_assistant_get_entity_history', arguments: { instanceId: inst.id, entityId: 'sensor.rack_power', hours: 3 } }));
  assert.deepEqual([hi.stats.min, hi.stats.max, hi.stats.avg, hi.points.length], [100, 300, 200, 2]);

  const cs = out(await c.callTool({ name: 'home_assistant_call_service', arguments: { instanceId: inst.id, domain: 'switch', service: 'toggle', entityId: 'switch.bureau_lamp' } }));
  assert.deepEqual([cs.ok, cs.sensitive], [true, true]);
  assert.equal(world.wsCalls.at(-1).service, 'toggle');
  const refused = await c.callTool({ name: 'home_assistant_call_service', arguments: { instanceId: inst.id, domain: 'switch', service: 'restart', entityId: 'switch.bureau_lamp' } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /invalid_input/);
  const bad = await c.callTool({ name: 'home_assistant_call_service', arguments: { instanceId: inst.id, domain: 'lock', service: 'unlock', entityId: 'lock.porte' } });
  assert.equal(bad.isError, true, 'domaine hors enum refusé par le schéma');
});

test('supervise : ouvre la session, statut d\'instance, instance désactivée, jeton invalide, balayage des supprimées', async () => {
  const { port } = await fakeHa();
  const connectors = createConnectors({ log: { warn() {}, error() {}, info() {} } });
  cleanups.push(() => connectors.close());
  const events = [];
  const gone = new Set();
  const ctx = {
    connectors: { websocket: connectors.websocket }, logger: { warn() {}, error() {} },
    events: { emit: (type, payload, o) => events.push({ type, payload, o }) },
    getInstance: async (id) => { if (gone.has(id)) throw Object.assign(new Error('404'), { statusCode: 404 }); return { id }; },
    db: null,
  };
  const mkInst = (id, extra = {}, enabled = true) => ({ id, enabled, config: { baseUrl: `http://127.0.0.1:${port}`, accessToken: TOKEN, allowedDomains: 'sensor', ...extra } });

  const a = mkInst('A');
  assert.equal((await supervise(a, ctx)).status, 'degraded', 'première passe : connexion en cours');
  await until(async () => (await supervise(a, ctx)).status === 'ok');
  assert.equal(sessionOf('A').live, true);

  const b = mkInst('B', { accessToken: 'mauvais' });
  await supervise(b, ctx);
  await until(async () => (await supervise(b, ctx)).status === 'down');
  assert.equal(events.filter((e) => e.o.instanceId === 'B').map((e) => e.payload.code)[0], 'AUTH');

  assert.equal(await supervise(mkInst('A', {}, false), ctx), undefined);
  assert.equal(sessionOf('A'), null, 'désactivée → session fermée');

  await supervise(mkInst('C'), ctx);
  assert.ok(sessionOf('C'));
  gone.add('C');
  await sweep(ctx, 'B', true);
  assert.equal(sessionOf('C'), null, 'instance supprimée → session fermée');
  assert.ok(sessionOf('B'));
  assert.equal(JSON.stringify(events).includes(TOKEN), false);
});
