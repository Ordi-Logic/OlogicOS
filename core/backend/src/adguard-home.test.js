// Module adguard-home : chargé par le loader réel, face à un faux AdGuard Home HTTP (Basic Auth).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as V from '../../../modules-homelab/adguard-home/backend/validate.js';
import * as C from '../../../modules-homelab/adguard-home/backend/collectors.js';
import { baseUrlOf } from '../../../modules-homelab/adguard-home/backend/client.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const USER = 'admin'; const PASS = 'AGH-very-secret-pass';
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const freshWorld = () => ({
  protection: true, disabledMs: 0, modernServices: true,
  rewrites: [{ domain: 'nas.home', answer: '10.0.0.5' }], userRules: ['||ads.example^'], services: ['youtube'],
  filters: [{ id: 1, name: 'AdGuard DNS filter', url: 'https://f.example/a.txt', enabled: true, last_updated: new Date().toISOString(), rules_count: 1000 },
    { id: 2, name: 'Old list', url: 'https://f.example/old.txt', enabled: true, last_updated: '2020-01-01T00:00:00Z', rules_count: 50 }],
  log: [
    { time: '2026-12-12T10:00:00Z', question: { name: 'ads.example', type: 'A' }, client: '192.168.1.10', client_info: { name: 'laptop' }, reason: 'FilteredBlackList', rule: '||ads.example^', upstream: '', elapsedMs: '0.5', cached: false },
    { time: '2026-12-12T09:59:00Z', question: { name: 'ok.example', type: 'A' }, client: '192.168.1.11', reason: 'NotFilteredNotFound', upstream: '1.1.1.1:53', elapsedMs: '12.34', cached: false },
    { time: '2026-12-12T09:58:00Z', question: { name: 'cached.example', type: 'A' }, client: '192.168.1.11', reason: 'NotFilteredNotFound', elapsedMs: '0', cached: true },
  ],
});

/** Faux AdGuard : enregistre les appels ; `world` est mutable. */
async function fakeAgh({ pass = PASS, world = freshWorld() } = {}) {
  const calls = [];
  const s = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const path = url.pathname.replace(/^\/control\//, '');
      const json = body ? JSON.parse(body) : null;
      calls.push({ method: req.method, path, body: json, query: Object.fromEntries(url.searchParams) });
      const send = (code, data) => { res.statusCode = code; if (typeof data === 'string') { res.setHeader('content-type', 'text/plain'); res.end(data); } else { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data)); } };
      if (req.headers.authorization !== `Basic ${Buffer.from(`${USER}:${pass}`).toString('base64')}`) return send(401, 'Unauthorized');
      const m = `${req.method} ${path}`;
      if (m === 'GET status') return send(200, { version: 'v0.107.52', running: true, protection_enabled: world.protection, protection_disabled_duration: world.disabledMs, dns_port: 53, http_port: 3000 });
      if (m === 'GET stats') return send(200, { num_dns_queries: 1000, num_blocked_filtering: 200, num_replaced_safebrowsing: 5, num_replaced_parental: 5, num_replaced_safesearch: 1, avg_processing_time: 0.0123, dns_queries: [1, 2, 3], blocked_filtering: [0, 1, 1], top_queried_domains: [{ 'a.com': 10 }], top_blocked_domains: [{ 'ads.example': 7 }], top_clients: [{ '192.168.1.10': 9 }], top_upstreams_responses: [{ '1.1.1.1:53': 100 }], top_upstreams_avg_time: [{ '1.1.1.1:53': 0.02 }] });
      if (m === 'GET filtering/status') return send(200, { enabled: true, interval: 24, filters: world.filters, whitelist_filters: [], user_rules: world.userRules });
      if (m === 'POST protection') { world.protection = json.enabled; world.disabledMs = json.duration ?? 0; return send(200, 'OK'); }
      if (m === 'GET querylog') return send(200, { oldest: '2026-12-12T09:00:00Z', data: world.log });
      if (m === 'GET rewrite/list') return send(200, world.rewrites);
      if (m === 'POST rewrite/add') { world.rewrites.push(json); return send(200, 'OK'); }
      if (m === 'POST rewrite/delete') { world.rewrites = world.rewrites.filter((r) => !(r.domain === json.domain && r.answer === json.answer)); return send(200, 'OK'); }
      if (m === 'PUT rewrite/update') return world.noUpdate ? send(404, 'nf') : (world.rewrites = world.rewrites.map((r) => (r.domain === json.target.domain && r.answer === json.target.answer ? json.update : r)), send(200, 'OK'));
      if (m === 'POST filtering/set_rules') { world.userRules = json.rules; return send(200, 'OK'); }
      if (m === 'POST filtering/refresh') return send(200, { updated: 2 });
      if (m === 'POST filtering/set_url') return send(200, 'OK');
      if (m === 'GET blocked_services/all') return world.modernServices ? send(200, { blocked_services: [{ id: 'youtube', name: 'YouTube', icon_svg: '<svg/>' }, { id: 'tiktok', name: 'TikTok' }] }) : send(404, 'nf');
      if (m === 'GET blocked_services/get') return send(200, { ids: world.services, schedule: { time_zone: 'UTC' } });
      if (m === 'PUT blocked_services/update') { world.services = json.ids; return send(200, 'OK'); }
      if (m === 'GET clients') return send(200, { clients: [{ name: 'laptop', ids: ['192.168.1.10'], blocked_services: ['youtube'] }], auto_clients: [{ name: 'nas', ip: '192.168.1.5', source: 'ARP' }] });
      return send(404, 'not found');
    });
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }));
  return { port: s.address().port, calls, world };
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
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'adguard-home', name, config: { instanceName: name, baseUrl: `http://127.0.0.1:${port}`, username: USER, password: PASS, ignoreSslErrors: true, pollingIntervalSec: 5, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/adguard-home/instances/${inst.id}${path}`, headers, payload });
  return { app, repos, admin, viewer, mk, client, call };
}
const out = (r) => JSON.parse(r.content[0].text);

test('validation : domaines, règles, protection, URL de base', () => {
  assert.equal(V.domain(' Example.COM. '), 'example.com');
  assert.equal(V.domain('*.homelab.local', { wildcard: true }), '*.homelab.local');
  assert.throws(() => V.domain('*.homelab.local'), { code: 'invalid_input' });
  for (const bad of ['a.com\n@@||x.com^', 'a b.com', '', 'a..com', '-a.com', 'a.com^$important', 'http://a.com']) assert.throws(() => V.domain(bad), { code: 'invalid_input' }, bad);
  assert.equal(V.ruleFor('Ads.Example', 'block').rule, '||ads.example^');
  assert.equal(V.ruleFor('ok.example', 'allow').rule, '@@||ok.example^');
  assert.throws(() => V.ruleFor('a.com', 'weird'), { code: 'invalid_input' });
  assert.equal(V.answer('10.0.0.1'), '10.0.0.1'); assert.equal(V.answer('::1'), '::1'); assert.equal(V.answer('traefik.home'), 'traefik.home');
  assert.deepEqual(V.protection({ enabled: false, durationSec: 300 }), { enabled: false, durationMs: 300_000 });
  assert.throws(() => V.protection({ enabled: false, durationSec: 7 }), { code: 'invalid_input' }); // UI : liste blanche
  assert.throws(() => V.protection({ enabled: false }, { mcp: true }), { code: 'invalid_input' }); // MCP : jamais illimité
  assert.throws(() => V.protection({ enabled: false, durationSec: 86_401 }, { mcp: true }), { code: 'invalid_input' });
  assert.equal(V.protection({ enabled: false, durationSec: 90 }, { mcp: true }).durationMs, 90_000);
  assert.throws(() => V.userRules(['ok', 'a\nb']), { code: 'invalid_input' });
  assert.throws(() => V.filterUrl('ftp://x/y'), { code: 'invalid_input' });
  assert.throws(() => V.filterUrl('https://u:p@x/y'), { code: 'invalid_input' });
  assert.equal(baseUrlOf({ baseUrl: 'http://10.0.0.1:3000' }), 'http://10.0.0.1:3000/');
  assert.equal(baseUrlOf({ baseUrl: 'https://dns.local/adguard/' }), 'https://dns.local/adguard/');
  for (const bad of ['ftp://x', 'http://u:p@x', 'http://x/?a=1', 'nope', '']) assert.throws(() => baseUrlOf({ baseUrl: bad }), { code: 'invalid_target' }, bad);
});

test('normalisation : KPI, pause, listes périmées, journal', () => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  const st = C.normStatus({ version: 'v1', running: true, protection_enabled: false, protection_disabled_duration: 60_000 }, now);
  assert.equal(st.pausedUntil, '2026-12-12T10:01:00.000Z');
  const snap = C.buildSnapshot({ now, fast: {
    status: { ok: true, v: { version: 'v1', running: true, protection_enabled: true } },
    stats: { ok: true, v: { num_dns_queries: 1000, num_blocked_filtering: 200, num_replaced_safebrowsing: 5, num_replaced_parental: 5, avg_processing_time: 0.0123 } },
    filtering: { ok: true, v: { filters: [{ id: 1, name: 'x', url: 'u', enabled: true, last_updated: '2020-01-01T00:00:00Z', rules_count: 3 }], user_rules: ['a'] } },
  } });
  assert.equal(snap.kpi.blockedPct, 21); assert.equal(snap.kpi.avgMs, 12.3);
  assert.equal(snap.filters.lists[0].stale, true); assert.equal(snap.filters.rulesTotal, 4);
  assert.equal(snap.status, 'ok'); // une liste périmée seule ne dégrade pas le service
  assert.equal(C.entryState('FilteredBlackList'), 'blocked'); assert.equal(C.entryState('Rewrite'), 'rewritten');
  assert.equal(C.entryState('NotFilteredNotFound', true), 'cache'); assert.equal(C.entryState('NotFilteredWhiteList'), 'allowed');
});

test('collecte, protection, droits et secrets', async () => {
  const { port, world, calls } = await fakeAgh();
  const { mk, call, viewer, admin, app } = await setup();
  const inst = await mk('AGH-1', port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const { snapshot: s } = (await call(inst, 'GET', '/latest')).json();
  assert.equal(s.version, 'v0.107.52'); assert.equal(s.kpi.queries, 1000); assert.equal(s.protection.enabled, true);
  assert.equal(JSON.stringify(s).includes(PASS), false);
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);
  // le mot de passe n'est jamais renvoyé par l'API d'instances
  const got = (await app.inject({ method: 'GET', url: `/api/instances/${inst.id}`, headers: admin })).json();
  assert.equal(got.config.password, '********');

  // pause 5 min : durée en ms transmise, snapshot recalé
  const p = await call(inst, 'POST', '/protection', admin, { enabled: false, durationSec: 300 });
  assert.equal(p.statusCode, 200, p.body);
  assert.equal(calls.findLast((c) => c.path === 'protection').body.duration, 300_000);
  assert.equal(p.json().snapshot.protection.enabled, false); assert.ok(p.json().snapshot.protection.pausedUntil);
  assert.equal((await call(inst, 'POST', '/protection', admin, { enabled: false, durationSec: 7 })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/protection', viewer, { enabled: true })).statusCode, 403);
  await call(inst, 'POST', '/protection', admin, { enabled: true });
  assert.equal(world.protection, true);
  assert.equal((await call({ id: 'inconnue' }, 'GET', '/latest')).statusCode, 404);
});

test('mauvais identifiants : instance down après 2 échecs, événement émis', async () => {
  const { port } = await fakeAgh({ pass: 'other' });
  const { mk, call, repos } = await setup();
  const inst = await mk('AGH-bad', port);
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'degraded');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(repos.events._all.some((e) => e.type === 'adguard-home.down'));
  assert.equal(JSON.stringify(repos.events._all).includes(PASS), false);
});

test('alerte de protection coupée trop longtemps, puis retour', async () => {
  const { port, world } = await fakeAgh();
  const { mk, call, repos } = await setup();
  const inst = await mk('AGH-pause', port, { protectionPauseAlertMin: 1 });
  world.protection = false;
  await call(inst, 'POST', '/refresh');
  const { stateOf } = await import('../../../modules-homelab/adguard-home/backend/state.js');
  stateOf(inst.id).protOffSince -= 5 * 60_000; // simule 5 min de pause
  await call(inst, 'POST', '/refresh');
  world.protection = true;
  await call(inst, 'POST', '/refresh');
  await new Promise((r) => setTimeout(r, 50));
  const types = repos.events._all.map((e) => e.type);
  assert.ok(types.includes('adguard-home.protection-paused-long')); assert.ok(types.includes('adguard-home.protection-recovered'));
});

test('journal, règles personnalisées (anti-injection), réécritures, listes, services', async () => {
  const { port, world, calls } = await fakeAgh();
  const { mk, call, admin, viewer } = await setup();
  const inst = await mk('AGH-2', port);

  const log = (await call(inst, 'GET', '/querylog?status=blocked&search=ads')).json();
  assert.deepEqual(log.entries.map((e) => e.domain), ['ads.example']);
  assert.equal(log.entries[0].state, 'blocked'); assert.equal(log.entries[0].clientName, 'laptop');
  assert.equal(calls.findLast((c) => c.path === 'querylog').query.response_status, 'blocked');
  assert.deepEqual((await call(inst, 'GET', '/querylog')).json().entries.map((e) => e.state), ['blocked', 'allowed', 'cache']);
  assert.equal((await call(inst, 'GET', '/querylog?status=evil')).statusCode, 400);

  // règle d'exception : retire le blocage opposé, une seule règle écrite
  const allow = await call(inst, 'POST', '/rules', admin, { domain: 'ads.example', kind: 'allow' });
  assert.equal(allow.statusCode, 200, allow.body);
  assert.deepEqual(world.userRules, ['@@||ads.example^']);
  assert.equal((await call(inst, 'POST', '/rules', admin, { domain: 'ads.example', kind: 'allow' })).json().changed, false);
  assert.equal((await call(inst, 'POST', '/rules', admin, { domain: 'x.com\n@@||evil.com^', kind: 'allow' })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/rules', viewer, { domain: 'x.com', kind: 'block' })).statusCode, 403);
  await call(inst, 'POST', '/rules', admin, { domain: 'ads.example', kind: 'allow', remove: true });
  assert.deepEqual(world.userRules, []);
  assert.equal((await call(inst, 'PUT', '/user-rules', admin, { rules: ['||a.com^', 'b\nc'] })).statusCode, 400);

  // réécritures : ajout idempotent, wildcard, mise à jour avec repli, suppression
  const add = { domain: '*.homelab.local', answer: '10.0.0.9' };
  assert.equal((await call(inst, 'POST', '/rewrites', admin, add)).json().changed, true);
  assert.equal((await call(inst, 'POST', '/rewrites', admin, add)).json().changed, false);
  assert.equal(world.rewrites.length, 2);
  world.noUpdate = true;
  const up = await call(inst, 'PUT', '/rewrites', admin, { target: add, update: { domain: '*.homelab.local', answer: '10.0.0.10' } });
  assert.equal(up.statusCode, 200, up.body);
  assert.ok(world.rewrites.some((r) => r.answer === '10.0.0.10')); assert.ok(!world.rewrites.some((r) => r.answer === '10.0.0.9'));
  assert.equal((await call(inst, 'DELETE', '/rewrites?domain=nas.home&answer=10.0.0.5')).json().changed, true);
  assert.equal((await call(inst, 'POST', '/rewrites', admin, { domain: 'bad domain', answer: '1.1.1.1' })).statusCode, 400);

  // listes
  assert.equal((await call(inst, 'GET', '/filters')).json().lists.find((l) => l.id === '2').stale, true);
  assert.equal((await call(inst, 'POST', '/filters/refresh')).json().updated, 4);
  assert.equal((await call(inst, 'PUT', '/filters', admin, { url: 'https://f.example/a.txt', enabled: false })).statusCode, 200);
  assert.deepEqual(calls.findLast((c) => c.path === 'filtering/set_url').body.data, { name: 'AdGuard DNS filter', url: 'https://f.example/a.txt', enabled: false });
  assert.equal((await call(inst, 'PUT', '/filters', admin, { url: 'https://f.example/inconnue.txt', enabled: true })).statusCode, 404);
  assert.equal((await call(inst, 'POST', '/filters', admin, { name: 'x', url: 'javascript:alert(1)' })).statusCode, 400);

  // services bloqués : icônes jamais relayées, identifiants inconnus refusés
  const sv = (await call(inst, 'GET', '/blocked-services')).json();
  assert.deepEqual(sv.services.map((s) => [s.id, s.blocked]), [['youtube', true], ['tiktok', false]]);
  assert.equal(JSON.stringify(sv).includes('svg'), false);
  assert.equal((await call(inst, 'PUT', '/blocked-services', admin, { ids: ['youtube', 'tiktok'] })).statusCode, 200);
  assert.deepEqual(world.services, ['youtube', 'tiktok']);
  assert.equal((await call(inst, 'PUT', '/blocked-services', admin, { ids: ['inconnu'] })).statusCode, 400);
  assert.equal((await call(inst, 'GET', '/clients')).json().clients[0].name, 'laptop');
});

test('synchronisation des réécritures : rapport par instance, échec partiel, idempotence', async () => {
  const a = await fakeAgh(); const b = await fakeAgh(); const c = await fakeAgh({ pass: 'other' });
  const { mk, app, admin, viewer } = await setup();
  const [i1, i2, i3] = [await mk('A', a.port), await mk('B', b.port), await mk('C-bad', c.port)];
  const sync = (headers, payload) => app.inject({ method: 'POST', url: '/api/modules/adguard-home/rewrites/sync', headers, payload });
  const body = { domain: '*.homelab.local', answer: '10.0.0.9', targetIds: [i1.id, i2.id, i3.id, 'inconnue'] };
  assert.equal((await sync(viewer, body)).statusCode, 403);
  const r = (await sync(admin, body)).json();
  assert.equal(r.ok, false);
  const by = Object.fromEntries(r.results.map((x) => [x.instanceId, x]));
  assert.equal(by[i1.id].changed, true); assert.equal(by[i2.id].changed, true);
  assert.equal(by[i3.id].code, 'AUTH'); assert.equal(by.inconnue.code, 'NOT_FOUND');
  assert.ok(a.world.rewrites.some((x) => x.domain === '*.homelab.local')); assert.ok(b.world.rewrites.some((x) => x.domain === '*.homelab.local'));
  // rejouer : idempotent
  const again = (await sync(admin, { ...body, targetIds: [i1.id, i2.id] })).json();
  assert.equal(again.ok, true); assert.deepEqual(again.results.map((x) => x.changed), [false, false]);
  const del = (await sync(admin, { ...body, targetIds: [i1.id, i2.id], mode: 'delete' })).json();
  assert.equal(del.ok, true); assert.ok(!a.world.rewrites.some((x) => x.domain === '*.homelab.local'));
  assert.equal((await sync(admin, { ...body, domain: 'a b' })).json().results.every((x) => !x.ok), true);
});

test('test-connection : version, mot de passe réutilisé seulement pour la même cible', async () => {
  const a = await fakeAgh(); const b = await fakeAgh();
  const { mk, app, admin, viewer } = await setup();
  const inst = await mk('T', a.port);
  const t = (headers, payload) => app.inject({ method: 'POST', url: '/api/modules/adguard-home/test-connection', headers, payload });
  assert.equal((await t(viewer, { baseUrl: `http://127.0.0.1:${a.port}` })).statusCode, 403);
  const ok = (await t(admin, { baseUrl: `http://127.0.0.1:${a.port}`, username: USER, password: PASS })).json();
  assert.deepEqual([ok.ok, ok.version, ok.protectionEnabled, ok.dnsPort], [true, 'v0.107.52', true, 53]);
  assert.equal((await t(admin, { instanceId: inst.id, baseUrl: `http://127.0.0.1:${a.port}`, username: USER, password: '********' })).json().ok, true);
  const other = (await t(admin, { instanceId: inst.id, baseUrl: `http://127.0.0.1:${b.port}`, username: USER, password: '' })).json();
  assert.deepEqual([other.ok, other.error], [false, 'password_required']);
  assert.equal(b.calls.length, 0); // le mot de passe stocké n'a pas été envoyé ailleurs
  assert.equal((await t(admin, { baseUrl: `http://127.0.0.1:${a.port}`, username: USER, password: 'faux' })).json().error, 'AUTH');
  assert.equal(JSON.stringify(ok).includes(PASS), false);
});

test('MCP : outils, clés lecture seule, validation, audit', async () => {
  const { port, world } = await fakeAgh();
  const { mk, client, app, admin, repos } = await setup();
  const inst = await mk('M', port);
  const names = (await (await client()).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('adguard_home_')).sort();
  assert.deepEqual(names, ['adguard_home_get_stats', 'adguard_home_list_dns_rewrites', 'adguard_home_manage_dns_rewrite', 'adguard_home_search_query_log', 'adguard_home_set_protection', 'adguard_home_toggle_custom_rule']);
  const ro = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json().key;
  const roNames = (await (await client(ro)).listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('adguard_home_')).sort();
  assert.deepEqual(roNames, ['adguard_home_get_stats', 'adguard_home_list_dns_rewrites', 'adguard_home_search_query_log']);

  const c = await client();
  const st = out(await c.callTool({ name: 'adguard_home_get_stats', arguments: { instanceId: inst.id } }));
  assert.equal(st.stats24h.blockedPct, 21); assert.equal(st.topBlockedDomains[0].name, 'ads.example'); assert.equal(JSON.stringify(st).includes(PASS), false);
  const q = out(await c.callTool({ name: 'adguard_home_search_query_log', arguments: { instanceId: inst.id, blockedOnly: true, domain: 'ads.example' } }));
  assert.equal(q.entries[0].rule, '||ads.example^');
  const cl = out(await c.callTool({ name: 'adguard_home_search_query_log', arguments: { instanceId: inst.id, clientIp: '192.168.1.11' } }));
  assert.deepEqual(cl.entries.map((e) => e.domain), ['ok.example', 'cached.example']);

  assert.equal((await c.callTool({ name: 'adguard_home_set_protection', arguments: { instanceId: inst.id, enabled: false } }).catch((e) => ({ isError: true, e }))).isError, true);
  assert.equal(world.protection, true);
  const pr = out(await c.callTool({ name: 'adguard_home_set_protection', arguments: { instanceId: inst.id, enabled: false, durationSec: 120 } }));
  assert.equal(pr.durationSec, 120); assert.equal(world.protection, false);
  assert.equal(out(await c.callTool({ name: 'adguard_home_manage_dns_rewrite', arguments: { instanceId: inst.id, action: 'add', domain: 'tr.home', answer: '10.0.0.2' } })).changed, true);
  assert.equal(out(await c.callTool({ name: 'adguard_home_list_dns_rewrites', arguments: { instanceId: inst.id } })).rewrites.length, 2);
  assert.equal((await c.callTool({ name: 'adguard_home_manage_dns_rewrite', arguments: { instanceId: inst.id, action: 'add', domain: 'x', answer: 'a b' } }).catch((e) => ({ isError: true, e }))).isError, true);
  assert.equal(out(await c.callTool({ name: 'adguard_home_toggle_custom_rule', arguments: { instanceId: inst.id, domain: 'ok.example', mode: 'allow' } })).rule, '@@||ok.example^');
  assert.ok(world.userRules.includes('@@||ok.example^'));
  await new Promise((r) => setTimeout(r, 50));
  const audits = repos.events._all.filter((e) => e.type === 'adguard-home.action');
  assert.ok(audits.length >= 4); assert.equal(JSON.stringify(repos.events._all).includes(PASS), false);
});
