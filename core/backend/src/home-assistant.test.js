// Module home-assistant : filtre, cache et session WebSocket face à un faux serveur Home Assistant.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { createWebsocketConnector } from './connectors/websocket.js';
import { createEntityFilter, compilePatterns } from '../../../modules-homelab/home-assistant/backend/filter.js';
import { createCache } from '../../../modules-homelab/home-assistant/backend/cache.js';
import { createSession, wsUrlOf, fingerprintOf } from '../../../modules-homelab/home-assistant/backend/session.js';

const TOKEN = 'HA-very-secret-token';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return; await wait(10); } throw new Error('until: délai dépassé'); }

const st = (entity_id, state, attributes = {}) => ({ entity_id, state, attributes, last_changed: '2026-01-01T00:00:00Z' });
const world = () => ({
  states: [
    st('sensor.rack_power', '120.5', { unit_of_measurement: 'W', device_class: 'power', friendly_name: 'Rack Power', secret_blob: 'x'.repeat(5000) }),
    st('sensor.garage_temp', '18', { unit_of_measurement: '°C', device_class: 'temperature' }),
    st('switch.bureau_lamp', 'off', { friendly_name: 'Lampe bureau' }),
    st('light.salon', 'on', { brightness: 200 }),
    st('device_tracker.phone', 'home'),
    st('automation.nuit', 'on'),
  ],
  areas: [{ area_id: 'office', name: 'Bureau' }],
  entities: [{ entity_id: 'switch.bureau_lamp', area_id: 'office' }, { entity_id: 'light.salon', device_id: 'dev1' }],
  devices: [{ id: 'dev1', area_id: 'office' }],
});

/** Faux serveur HA : auth_required → auth → auth_ok, subscribe/get_states/registres/call_service/ping. */
async function fakeHa({ w = world(), token = TOKEN, failRegistries = false } = {}) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', path: '/api/websocket' });
  await new Promise((r) => wss.on('listening', r));
  const h = { w, port: wss.address().port, sockets: new Set(), authCount: 0, calls: [], subId: null, tokens: [] };
  wss.on('connection', (s) => {
    h.sockets.add(s); s.on('close', () => h.sockets.delete(s));
    const send = (o) => s.readyState === 1 && s.send(JSON.stringify(o));
    s.sendEvent = (data) => send({ id: h.subId, type: 'event', event: { event_type: 'state_changed', data } });
    send({ type: 'auth_required', ha_version: '2026.1.0' });
    s.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'auth') { h.authCount++; h.tokens.push(m.access_token); return m.access_token === token ? send({ type: 'auth_ok', ha_version: '2026.1.0' }) : send({ type: 'auth_invalid', message: 'bad' }); }
      const ok = (result = null) => send({ id: m.id, type: 'result', success: true, result });
      if (m.type === 'subscribe_events') { h.subId = m.id; return ok(); }
      if (m.type === 'get_states') return ok(h.w.states);
      if (m.type === 'config/area_registry/list') return failRegistries ? send({ id: m.id, type: 'result', success: false, error: { code: 'unauthorized' } }) : ok(h.w.areas);
      if (m.type === 'config/entity_registry/list') return ok(h.w.entities);
      if (m.type === 'config/device_registry/list') return ok(h.w.devices);
      if (m.type === 'ping') return h.mutePong ? undefined : send({ id: m.id, type: 'pong' });
      if (m.type === 'call_service') { h.calls.push(m); return m.domain === 'light' ? send({ id: m.id, type: 'result', success: false, error: { code: 'not_found' } }) : ok({}); }
    });
  });
  h.dropAll = () => { for (const s of h.sockets) s.terminate(); };
  h.close = async () => { h.dropAll(); await new Promise((r) => wss.close(r)); };
  cleanups.push(h.close);
  return h;
}

const FAST = { backoffBaseMs: 20, backoffMaxMs: 60, stableMs: 100, requestTimeoutMs: 1000, authTimeoutMs: 500, pingMs: 5000, numericMinIntervalMs: 60_000 };
function makeSession(h, over = {}, { pinned = [] } = {}) {
  const events = []; const connector = createWebsocketConnector(); const logs = [];
  const s = createSession({
    instanceId: 'i1', connector, timings: FAST,
    emit: (type, payload, opts) => events.push({ type, payload, opts }),
    logger: { warn: (...a) => logs.push(a), error: (...a) => logs.push(a) },
    config: { baseUrl: `http://127.0.0.1:${h.port}`, accessToken: TOKEN, ignoreSslErrors: true, allowedDomains: 'sensor,switch,light,climate', entityFilterPattern: '', ...over },
  });
  s.setPinned(pinned);
  cleanups.push(async () => { s.close(); await connector.close(); });
  return { s, events, logs };
}

// ---------- filtre ----------
test('filtre : domaines et motifs glob / regex sur id et nom', () => {
  const f = createEntityFilter({ allowedDomains: 'sensor, switch', entityFilterPattern: '*rack*,/^switch\\.bureau/,*Garage*' });
  assert.equal(f.accepts('sensor.rack_power'), true);
  assert.equal(f.accepts('switch.bureau_lamp'), true);
  assert.equal(f.accepts('sensor.x', 'Température garage'), true);
  assert.equal(f.accepts('sensor.salon_temp'), false);
  assert.equal(f.accepts('light.rack'), false, 'domaine non autorisé');
  assert.equal(f.accepts('not an id'), false);
  assert.equal(createEntityFilter({}).accepts('camera.porche'), true, 'domaines par défaut, sans motif');
});

test('filtre : motifs dangereux ou invalides refusés', () => {
  for (const bad of ['/(a+)+$/', '/(a)\\1/', '/(?<=a)b/', '/[/', 'x'.repeat(101), Array.from({ length: 21 }, (_, i) => `a${i}`).join(',')]) {
    assert.throws(() => compilePatterns(bad), (e) => e.code === 'INVALID_CONFIG', bad.slice(0, 20));
  }
  assert.throws(() => createEntityFilter({ allowedDomains: 'sensor,Bad Domain!' }), (e) => e.code === 'INVALID_CONFIG');
  assert.ok(compilePatterns('a.b*').some((re) => re.test('A.Bxyz')), 'le point du glob est littéral, insensible à la casse');
  assert.equal(compilePatterns('a.b')[0].test('axb'), false);
});

// ---------- cache ----------
test('cache : filtrage à l\'ingestion, attributs réduits, pièces via entité puis appareil', () => {
  const w = world();
  const c = createCache({ filter: createEntityFilter({ allowedDomains: 'sensor,switch,light' }) });
  c.setRegistries(w);
  const r = c.load(w.states);
  assert.equal(r.kept, 4);
  assert.equal(c.get('device_tracker.phone'), null);
  assert.equal(c.get('sensor.rack_power').attributes.secret_blob, undefined);
  assert.equal(c.get('sensor.rack_power').attributes.unit_of_measurement, 'W');
  assert.equal(c.get('switch.bureau_lamp').area, 'Bureau');
  assert.equal(c.get('light.salon').area, 'Bureau');
  assert.deepEqual(c.areas(), ['Bureau']);
  assert.equal(c.list({ area: 'bureau' }).total, 2);
  assert.equal(c.list({ q: 'rack' }).items[0].entityId, 'sensor.rack_power');
  assert.equal(c.list({ domain: 'sensor', limit: 1 }).items.length, 1);
});

test('cache : plafond maxEntities, épinglées toujours conservées, suppression', () => {
  const c = createCache({ filter: createEntityFilter({ allowedDomains: 'sensor' }), maxEntities: 2 });
  c.setPinned(['sensor.z_pinned']);
  c.load(['a', 'b', 'c', 'z_pinned'].map((n) => st(`sensor.${n}`, '1')));
  assert.ok(c.get('sensor.z_pinned'));
  assert.equal(c.size, 2, "l'épinglée est chargée en premier et occupe un emplacement");
  assert.equal(c.truncated, 2);
  assert.equal(c.apply({ entity_id: 'sensor.new', new_state: st('sensor.new', '1') }), null, 'plafond atteint à chaud');
  const r = c.apply({ entity_id: 'sensor.z_pinned', new_state: null });
  assert.equal(r.removed, true);
  assert.equal(c.get('sensor.z_pinned'), null);
});

// ---------- session ----------
test('wsUrlOf / fingerprintOf', () => {
  assert.equal(wsUrlOf('http://ha:8123'), 'ws://ha:8123/api/websocket');
  assert.equal(wsUrlOf('https://ha.lan/sub/'), 'wss://ha.lan/sub/api/websocket');
  assert.throws(() => wsUrlOf('ftp://x'), (e) => e.code === 'INVALID_CONFIG');
  assert.throws(() => wsUrlOf('http://u:p@x'), (e) => e.code === 'INVALID_CONFIG');
  const base = { baseUrl: 'http://a', accessToken: 't' };
  assert.notEqual(fingerprintOf(base), fingerprintOf({ ...base, accessToken: 't2' }));
  assert.ok(!fingerprintOf(base).includes('t2'));
});

test('session : auth_required → auth → auth_ok, bootstrap filtré, registres, live', async () => {
  const h = await fakeHa();
  const { s, events } = makeSession(h);
  s.start();
  await until(() => s.live);
  const st1 = s.status();
  assert.equal(st1.haVersion, '2026.1.0');
  assert.equal(st1.entities, 4, 'device_tracker et automation filtrés');
  assert.equal(s.cache.get('switch.bureau_lamp').area, 'Bureau');
  assert.deepEqual(h.tokens, [TOKEN]);
  assert.equal(events.length, 0, 'aucun événement hors entités épinglées');
});

test('session : registres refusés (non-admin) → tolérés sans pièces', async () => {
  const h = await fakeHa({ failRegistries: true });
  const { s } = makeSession(h);
  s.start();
  await until(() => s.live);
  assert.equal(s.cache.get('switch.bureau_lamp').area, null);
});

test('session : state_changed → cache à jour, événement seulement pour les épinglées', async () => {
  const h = await fakeHa();
  const { s, events } = makeSession(h, {}, { pinned: ['switch.bureau_lamp', 'sensor.rack_power'] });
  s.start();
  await until(() => s.live);
  const sock = [...h.sockets][0];
  sock.sendEvent({ entity_id: 'light.salon', new_state: st('light.salon', 'off') }); // non épinglée
  sock.sendEvent({ entity_id: 'switch.bureau_lamp', new_state: st('switch.bureau_lamp', 'on', { friendly_name: 'Lampe bureau' }) });
  await until(() => events.length === 1);
  assert.equal(s.cache.get('light.salon').state, 'off');
  assert.equal(s.cache.get('switch.bureau_lamp').state, 'on');
  const e = events[0];
  assert.equal(e.type, 'home-assistant.entity_changed');
  assert.equal(e.opts.instanceId, 'i1');
  assert.deepEqual([e.payload.entityId, e.payload.state, e.payload.previous, e.payload.area], ['switch.bureau_lamp', 'on', 'off', 'Bureau']);
  assert.ok(!JSON.stringify(events).includes(TOKEN));
});

test('session : anti-flood des capteurs numériques (≥ 1 % ou 30 s)', async () => {
  const h = await fakeHa();
  const { s, events } = makeSession(h, {}, { pinned: ['sensor.rack_power'] });
  s.start();
  await until(() => s.live);
  const sock = [...h.sockets][0];
  const push = (v) => sock.sendEvent({ entity_id: 'sensor.rack_power', new_state: st('sensor.rack_power', String(v), { unit_of_measurement: 'W' }) });
  push(120.5); push(120.6); push(120.6); // 1er : émis ; ensuite < 1 % ou identique : ignorés
  await wait(80);
  assert.equal(events.length, 1);
  push(150);
  await until(() => events.length === 2);
  assert.equal(events[1].payload.state, '150');
  assert.equal(s.cache.get('sensor.rack_power').state, '150', 'le cache suit toujours la valeur réelle');
});

test('session : deltas reçus pendant la synchronisation rejoués après get_states', async () => {
  const h = await fakeHa();
  const { s, events } = makeSession(h, {}, { pinned: ['switch.bureau_lamp'] });
  // Le serveur pousse un delta dès la réponse à subscribe_events, avant get_states.
  const orig = h.w.states;
  Object.defineProperty(h.w, 'states', { get() { return orig; } });
  s.start();
  await until(() => h.subId !== null);
  [...h.sockets][0].sendEvent({ entity_id: 'switch.bureau_lamp', new_state: st('switch.bureau_lamp', 'on') });
  await until(() => s.live);
  await wait(50);
  assert.equal(s.cache.get('switch.bureau_lamp').state, 'on');
});

test('session : auth_invalid → arrêt définitif, une seule tentative, code AUTH sans secret', async () => {
  const h = await fakeHa({ token: 'autre' });
  const { s, events, logs } = makeSession(h);
  s.start();
  await until(() => s.status().state === 'auth_failed');
  await wait(150);
  assert.equal(h.authCount, 1, 'pas de boucle de reconnexion');
  assert.deepEqual(events.map((e) => [e.type, e.payload.code, e.opts.severity]), [['home-assistant.connection_lost', 'AUTH', 'warning']]);
  assert.ok(!JSON.stringify([events, logs]).includes(TOKEN));
});

test('session : perte → connection_lost une fois, reconnexion + resynchro → connection_restored', async () => {
  const h = await fakeHa();
  const { s, events } = makeSession(h);
  s.start();
  await until(() => s.live);
  h.w.states = [...h.w.states, st('sensor.new_one', '5')];
  h.dropAll();
  await until(() => events.some((e) => e.type === 'home-assistant.connection_restored'));
  await until(() => s.live);
  assert.deepEqual(events.map((e) => e.type), ['home-assistant.connection_lost', 'home-assistant.connection_restored']);
  assert.equal(events[0].opts.severity, 'warning');
  assert.equal(events[1].opts.persist, true, 'la reprise est stockée comme la perte (journal apparié)');
  assert.ok(s.cache.get('sensor.new_one'), 'cache resynchronisé');
  assert.ok(h.authCount >= 2);
});

test('session : serveur injoignable → reconnexions avec backoff, un seul connection_lost', async () => {
  const h = await fakeHa();
  const port = h.port;
  await h.close();
  const { s, events } = makeSession({ port });
  s.start();
  await until(() => events.some((e) => e.type === 'home-assistant.connection_lost'));
  await wait(250); // plusieurs reconnexions : toujours un seul événement
  assert.equal(s.live, false);
  assert.equal(events.filter((e) => e.type === 'home-assistant.connection_lost').length, 1);
  assert.equal(s.status().state === 'reconnecting' || s.status().state === 'connecting', true);
});

test('session : call_service via WebSocket, erreurs génériques', async () => {
  const h = await fakeHa();
  const { s } = makeSession(h);
  await assert.rejects(s.callService({ domain: 'switch', service: 'turn_on', entityId: 'switch.bureau_lamp' }), (e) => e.code === 'NOT_CONNECTED');
  s.start();
  await until(() => s.live);
  await s.callService({ domain: 'switch', service: 'turn_on', entityId: 'switch.bureau_lamp', data: {} });
  assert.deepEqual([h.calls[0].domain, h.calls[0].service, h.calls[0].target], ['switch', 'turn_on', { entity_id: 'switch.bureau_lamp' }]);
  await assert.rejects(s.callService({ domain: 'light', service: 'turn_on', entityId: 'light.salon' }), (e) => e.code === 'SERVICE_FAILED');
  await assert.rejects(s.callService({ domain: 'switch', service: 'turn_on', entityId: 'bad id' }), (e) => e.code === 'INVALID_ENTITY');
});

test('session : close() arrête tout, aucune reconnexion', async () => {
  const h = await fakeHa();
  const { s } = makeSession(h);
  s.start();
  await until(() => s.live);
  s.close();
  await wait(150);
  assert.equal(s.status().state, 'closed');
  assert.equal(h.authCount, 1);
  assert.equal(h.sockets.size, 0);
});

test('session : pong applicatif absent → fermeture puis reconnexion', async () => {
  const h = await fakeHa();
  h.mutePong = true;
  const { s, events } = makeSession(h, {}, {});
  s.close();
  const connector = createWebsocketConnector();
  const ev = [];
  const s2 = createSession({
    instanceId: 'i2', connector, emit: (t) => ev.push(t), logger: {},
    timings: { ...FAST, pingMs: 40, pongTimeoutMs: 40 },
    config: { baseUrl: `http://127.0.0.1:${h.port}`, accessToken: TOKEN, allowedDomains: 'sensor' },
  });
  cleanups.push(async () => { s2.close(); await connector.close(); });
  s2.start();
  await until(() => ev.includes('home-assistant.connection_lost'));
  await until(() => h.authCount >= 2, 4000); // reconnecte après la perte
  void events;
});

// ---------- actions ----------
import * as A from '../../../modules-homelab/home-assistant/backend/actions.js';
import { createClient, baseUrlOf, reduceHistory, downsample, HaError } from '../../../modules-homelab/home-assistant/backend/client.js';
import { createRestConnector } from './connectors/rest.js';
import http from 'node:http';

const mkCache = () => { const c = createCache({ filter: createEntityFilter({ allowedDomains: 'switch,light,climate,cover,scene,script,camera,sensor' }) }); c.load(['switch.a', 'light.l', 'climate.c', 'cover.g', 'scene.s', 'script.x', 'camera.porche', 'sensor.p'].map((e) => st(e, 'on'))); return c; };
const code = (fn) => { try { fn(); return 'no-error'; } catch (e) { return e.code; } };

test('actions : appels autorisés et formes canoniques', () => {
  const c = mkCache();
  assert.deepEqual(A.validateCall({ domain: 'switch', service: 'toggle', entityId: 'switch.a' }, c), { domain: 'switch', service: 'toggle', entityId: 'switch.a', data: {} });
  assert.deepEqual(A.validateCall({ domain: 'light', service: 'turn_on', entityId: 'light.l', data: { brightness_pct: 50, rgb_color: [1, 2, 3] } }, c).data, { brightness_pct: 50, rgb_color: [1, 2, 3] });
  assert.deepEqual(A.validateCall({ domain: 'climate', service: 'set_temperature', entityId: 'climate.c', data: { temperature: 21.5 } }, c).data, { temperature: 21.5 });
  assert.deepEqual(A.validateCall({ domain: 'climate', service: 'set_hvac_mode', entityId: 'climate.c', data: { hvac_mode: 'heat' } }, c).data, { hvac_mode: 'heat' });
  for (const s of ['open_cover', 'close_cover', 'stop_cover']) assert.equal(A.validateCall({ domain: 'cover', service: s, entityId: 'cover.g' }, c).service, s);
  assert.equal(A.validateCall({ domain: 'scene', service: 'turn_on', entityId: 'scene.s' }, c).entityId, 'scene.s');
  assert.equal(A.validateCall({ domain: 'script', service: 'turn_on', entityId: 'script.x' }, c).domain, 'script');
});

test('actions : refus (service hors liste, domaine ≠ entité, entité inconnue, paramètres hors bornes)', () => {
  const c = mkCache();
  const v = (o) => code(() => A.validateCall(o, c));
  assert.equal(v({ domain: 'lock', service: 'unlock', entityId: 'lock.door' }), 'invalid_input');
  assert.equal(v({ domain: 'homeassistant', service: 'restart', entityId: 'switch.a' }), 'invalid_input');
  assert.equal(v({ domain: 'switch', service: 'reload', entityId: 'switch.a' }), 'invalid_input');
  assert.equal(v({ domain: '__proto__', service: 'x', entityId: 'switch.a' }), 'invalid_input');
  assert.equal(v({ domain: 'switch', service: 'toggle', entityId: 'light.l' }), 'invalid_input', 'domaine ≠ entité');
  assert.equal(v({ domain: 'switch', service: 'toggle', entityId: 'switch.zz' }), 'NOT_FOUND');
  assert.equal(v({ domain: 'switch', service: 'toggle', entityId: 'bad id' }), 'invalid_input');
  assert.equal(v({ domain: 'switch', service: 'toggle', entityId: 'switch.a', data: { x: 1 } }), 'invalid_input');
  assert.equal(v({ domain: 'light', service: 'turn_on', entityId: 'light.l', data: { brightness_pct: 101 } }), 'invalid_input');
  assert.equal(v({ domain: 'light', service: 'turn_on', entityId: 'light.l', data: { rgb_color: [0, 0, 256] } }), 'invalid_input');
  assert.equal(v({ domain: 'light', service: 'turn_on', entityId: 'light.l', data: { effect: 'x' } }), 'invalid_input');
  assert.equal(v({ domain: 'climate', service: 'set_temperature', entityId: 'climate.c', data: { temperature: 'hot' } }), 'invalid_input');
  assert.equal(v({ domain: 'climate', service: 'set_temperature', entityId: 'climate.c', data: {} }), 'invalid_input');
  assert.equal(v({ domain: 'climate', service: 'set_hvac_mode', entityId: 'climate.c', data: { hvac_mode: 'explode' } }), 'invalid_input');
  assert.equal(v({ domain: 'script', service: 'turn_on', entityId: 'script.x', data: { variables: {} } }), 'invalid_input');
  assert.equal(v({ domain: 'switch', service: 'toggle', entityId: 'switch.a', data: [] }), 'invalid_input');
  assert.ok(A.isSensitive('switch') && A.isSensitive('cover') && A.isSensitive('script') && !A.isSensitive('light'));
});

test('actions : épingles, heures, caméras', () => {
  assert.deepEqual(A.validatePin({ entityId: 'sensor.p', label: ' Rack ', category: 'rack-power' }), { entityId: 'sensor.p', label: 'Rack', category: 'rack-power' });
  assert.equal(code(() => A.validatePin({ entityId: 'sensor.p', category: 'autre' })), 'invalid_input');
  assert.equal(code(() => A.validatePin({ entityId: 'sensor.p', label: 'x'.repeat(61), category: 'energy' })), 'invalid_input');
  assert.equal(code(() => A.validatePin({ entityId: 'sensor.p', label: 'a\nb', category: 'energy' })), 'invalid_input');
  assert.equal(A.validateHours(undefined), 24);
  assert.equal(A.validateHours('6'), 6);
  for (const b of [0, 169, 1.5, 'x']) assert.equal(code(() => A.validateHours(b)), 'invalid_input');
  assert.ok(A.isCameraId('camera.porche') && !A.isCameraId('camera.a/../b') && !A.isCameraId('sensor.x'));
});

// ---------- client REST ----------
async function fakeHaHttp({ token = TOKEN } = {}) {
  const calls = [];
  const JPEG = Buffer.from('ffd8ffe000104a464946', 'hex');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization, body });
      const send = (code, data, type = 'application/json') => { res.statusCode = code; res.setHeader('content-type', type); res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data)); };
      if (req.headers.authorization !== `Bearer ${token}`) return send(401, 'Unauthorized', 'text/plain');
      if (url.pathname === '/api/') return send(200, { message: 'API running.' });
      if (url.pathname === '/api/config') return send(200, { version: '2026.1.0', location_name: 'Maison', time_zone: 'America/Toronto' });
      if (url.pathname === '/api/states') return send(200, world().states);
      if (url.pathname.startsWith('/api/history/period/')) return send(200, [[{ state: '100', last_changed: '2026-01-01T00:00:00Z' }, { state: 'unavailable', last_changed: '2026-01-01T01:00:00Z' }, { state: '200', last_changed: '2026-01-01T02:00:00Z' }]]);
      if (url.pathname.startsWith('/api/camera_proxy/')) return url.pathname.endsWith('.broken') ? send(200, 'pas une image', 'text/html') : send(200, JPEG, 'image/jpeg');
      if (url.pathname.startsWith('/api/services/')) return send(200, []);
      send(404, 'nf', 'text/plain');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  return { calls, base: `http://127.0.0.1:${server.address().port}` };
}
const restCtx = () => { const rest = createRestConnector(); cleanups.push(() => rest.close()); return { connectors: { rest } }; };

test('client : test() → version, lieu, fuseau, nombre d\'entités ; jeton Bearer', async () => {
  const f = await fakeHaHttp();
  const r = await createClient({ baseUrl: f.base, accessToken: TOKEN }, restCtx()).test();
  assert.deepEqual(r, { version: '2026.1.0', locationName: 'Maison', timeZone: 'America/Toronto', entityCount: 6 });
  assert.ok(f.calls.every((c) => c.auth === `Bearer ${TOKEN}`));
});

test('client : jeton invalide → AUTH ; jeton masqué/absent refusé avant tout appel ; URL invalide', async () => {
  const f = await fakeHaHttp({ token: 'autre' });
  await assert.rejects(createClient({ baseUrl: f.base, accessToken: TOKEN }, restCtx()).test(), (e) => e instanceof HaError && e.code === 'AUTH' && !JSON.stringify(e).includes(TOKEN));
  for (const t of ['', '********', undefined]) assert.throws(() => createClient({ baseUrl: f.base, accessToken: t }, restCtx()), (e) => e.code === 'AUTH');
  for (const u of ['ftp://x', 'http://u:p@x', 'http://x/?a=1', 'nope']) assert.throws(() => baseUrlOf({ baseUrl: u }), (e) => e.code === 'invalid_target');
  assert.equal(baseUrlOf({ baseUrl: 'https://ha.lan/sub/' }), 'https://ha.lan/sub/');
});

test('client : history() → points numériques, états indisponibles ignorés', async () => {
  const f = await fakeHaHttp();
  const r = await createClient({ baseUrl: f.base, accessToken: TOKEN }, restCtx()).history('sensor.rack_power', 24);
  assert.equal(r.numeric, true);
  assert.deepEqual(r.points.map((p) => p.v), [100, 200]);
  const call = f.calls.at(-1);
  assert.match(call.path, /^\/api\/history\/period\/\d{4}-/);
  assert.equal(call.query.filter_entity_id, 'sensor.rack_power');
  assert.ok('minimal_response' in call.query && 'no_attributes' in call.query);
  await assert.rejects(createClient({ baseUrl: f.base, accessToken: TOKEN }, restCtx()).history('bad id', 24), (e) => e.code === 'invalid_input');
});

test('client : reduceHistory / downsample', () => {
  const many = Array.from({ length: 1000 }, (_, i) => ({ t: i, v: i }));
  const d = downsample(many);
  assert.ok(d.length <= 300 && d.length > 250);
  assert.equal(downsample([{ t: 1, v: 1 }]).length, 1);
  const bin = reduceHistory([[{ state: 'on', last_changed: '2026-01-01T00:00:00Z' }, { state: 'off', last_changed: '2026-01-01T01:00:00Z' }]]);
  assert.equal(bin.numeric, false);
  assert.deepEqual(bin.points.map((p) => p.s), ['on', 'off']);
  assert.deepEqual(reduceHistory(null), { numeric: false, points: [] });
});

test('client : snapshot() → dataUrl image ; contenu non image refusé ; entité invalide', async () => {
  const f = await fakeHaHttp();
  const api = createClient({ baseUrl: f.base, accessToken: TOKEN }, restCtx());
  const r = await api.snapshot('camera.porche');
  assert.equal(r.contentType, 'image/jpeg');
  assert.ok(r.dataUrl.startsWith('data:image/jpeg;base64,'));
  assert.ok(!r.dataUrl.includes(TOKEN));
  await assert.rejects(api.snapshot('camera.broken'), (e) => e.code === 'PROTOCOL');
  await assert.rejects(api.snapshot('camera.a/../../config'), (e) => e.code === 'invalid_input');
});

test('client : callService() REST de repli', async () => {
  const f = await fakeHaHttp();
  await createClient({ baseUrl: f.base, accessToken: TOKEN }, restCtx()).callService({ domain: 'light', service: 'turn_on', entityId: 'light.l', data: { brightness_pct: 10 } });
  const c = f.calls.at(-1);
  assert.deepEqual([c.method, c.path, JSON.parse(c.body)], ['POST', '/api/services/light/turn_on', { entity_id: 'light.l', brightness_pct: 10 }]);
});
