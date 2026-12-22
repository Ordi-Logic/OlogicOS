// Module cloudflare : chargé par le loader réel, face à une fausse API Cloudflare (connecteur REST substitué) et une base en mémoire.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';
import * as D from '../../../modules-homelab/cloudflare/backend/dns.js';
import * as Z from '../../../modules-homelab/cloudflare/backend/zone.js';
import { parseNames } from '../../../modules-homelab/cloudflare/backend/ddns.js';
import { mapError, setThrottle } from '../../../modules-homelab/cloudflare/backend/client.js';

setThrottle(0);
const ROOT = 'root-key-0123456789-abcdefghij';
const TOKEN = 'CF-very-secret-api-token-0123456789';
const ZID = 'a'.repeat(32);
const ACC = 'b'.repeat(32);
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

function fakeDb() {
  const cols = new Map();
  const match = (d, f) => Object.entries(f).every(([k, v]) => d[k] === v);
  const make = () => {
    const rows = [];
    return {
      rows, createIndex: async () => 'ok',
      find: (f = {}, o = {}) => { let r = rows.filter((d) => match(d, f)); if (o.limit) r = r.slice(0, o.limit); return { toArray: async () => r.map((x) => structuredClone(x)) }; },
      findOne: async (f) => { const r = rows.find((d) => match(d, f)); return r ? structuredClone(r) : null; },
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      deleteMany: async () => ({}), updateMany: async () => ({}),
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) { if (!o.upsert) return { matchedCount: 0 }; d = { ...f }; rows.push(d); }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return { matchedCount: 1 };
      },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, listCollections: () => ({ toArray: async () => [] }), cols };
}

const freshWorld = () => ({
  ip: '203.0.113.7', calls: [], purged: [],
  zones: [{ id: ZID, name: 'example.com', status: 'active', paused: false, type: 'full', plan: { name: 'Free' }, name_servers: ['a.ns.cloudflare.com'] }],
  records: [
    { id: '1'.repeat(32), type: 'A', name: 'home.example.com', content: '198.51.100.1', ttl: 1, proxied: false, proxiable: true },
    { id: '2'.repeat(32), type: 'CNAME', name: 'www.example.com', content: 'example.com', ttl: 300, proxied: true, proxiable: true },
  ],
  tunnels: [{ id: 't1', name: 'home', status: 'healthy', connections: [{ colo_name: 'YUL', origin_ip: '203.0.113.7', client_version: '2026.1.0' }] }],
  settings: { ssl: 'full', always_use_https: 'on', development_mode: 'off', security_level: 'medium', min_tls_version: '1.2' }, forceStatus: null,
});

function fakeRest(world) {
  const ok = (result, info) => ({ status: 200, ok: true, body: { success: true, errors: [], messages: [], result, ...(info ? { result_info: info } : {}) } });
  const fail = (status, code = 1000) => ({ status, ok: false, body: { success: false, errors: [{ code, message: 'REMOTE TEXT MUST NOT LEAK' }], result: null } });
  return {
    async request(opts) {
      if (String(opts.url ?? '').includes('cdn-cgi/trace')) { if (String(opts.url).includes('[')) return { status: 200, body: '' }; return { status: 200, body: `fl=1\nip=${world.ip}\nts=1\n` }; }
      assert.equal(opts.baseUrl, 'https://api.cloudflare.com/client/v4/'); // cible fixe
      assert.equal(opts.auth?.type, 'bearer');
      world.calls.push({ method: opts.method, path: opts.path, json: opts.json });
      if (opts.auth.token !== TOKEN) return fail(401, 9109);
      if (world.forceStatus) return fail(world.forceStatus);
      const p = opts.path; const m = opts.method;
      const page = (rows, q = opts.query ?? {}) => ok(rows.slice(0, Number(q.per_page) || 100), { page: 1, per_page: Number(q.per_page) || 100, total_pages: 1, total_count: rows.length });
      if (p === 'user/tokens/verify') return ok({ status: 'active', expires_on: world.expires ?? null });
      if (p === 'zones') { const n = opts.query?.name; return page(n ? world.zones.filter((z) => z.name === n) : world.zones); }
      let x;
      if ((x = /^zones\/(\w+)$/.exec(p))) return world.zones.find((z) => z.id === x[1]) ? ok(world.zones[0]) : fail(404);
      if ((x = /^zones\/(\w+)\/dns_records$/.exec(p))) {
        if (m === 'GET') { const q = opts.query ?? {}; return page(world.records.filter((r) => (!q.type || r.type === q.type) && (!q.name || r.name === q.name))); }
        if (m === 'POST') { const r = { id: String(world.records.length + 3).repeat(32).slice(0, 32), proxiable: true, ...opts.json }; world.records.push(r); return ok(r); }
      }
      if ((x = /^zones\/(\w+)\/dns_records\/(\w+)$/.exec(p))) {
        const r = world.records.find((q) => q.id === x[2]);
        if (!r) return fail(404);
        if (m === 'GET') return ok(r);
        if (m === 'PATCH') { Object.assign(r, opts.json); return ok(r); }
        if (m === 'DELETE') { world.records.splice(world.records.indexOf(r), 1); return ok({ id: r.id }); }
      }
      if ((x = /^zones\/(\w+)\/settings\/(\w+)$/.exec(p))) { if (m === 'PATCH') { world.settings[x[2]] = opts.json.value; return ok({ value: opts.json.value }); } return ok({ value: world.settings[x[2]] }); }
      if (/\/dnssec$/.test(p)) return ok({ status: 'disabled' });
      if (/\/purge_cache$/.test(p)) { world.purged.push(opts.json); return ok({ id: ZID }); }
      if (/dns_analytics\/report$/.test(p)) {
        if (world.freePlan && opts.query.dimensions === 'queryType') return { status: 403, ok: false, body: { success: false, errors: [{ code: 1034, message: 'Query Type is not available for your plan.' }], result: null } };
        if (world.freePlan && Date.parse(opts.query.until) - Date.parse(opts.query.since) > 6 * 3_600_000 + 1000) return { status: 403, ok: false, body: { success: false, errors: [{ code: 1034, message: 'Maximum queryable time period for the free plan is 6h0m0s.' }], result: null } };
      }
      if (/dns_analytics\/report$/.test(p)) return ok({ totals: { queryCount: 42 }, data: [{ dimensions: ['A'], metrics: [30] }, { dimensions: ['AAAA'], metrics: [12] }] });
      if (/cfd_tunnel$/.test(p)) return page(world.tunnels);
      if (/rulesets$/.test(p)) return page([]);
      if (/access_rules\/rules$/.test(p)) return page([{ id: 'r1', mode: 'block', configuration: { target: 'ip', value: '192.0.2.1' }, notes: 'x' }]);
      if (/audit_logs$/.test(p)) return ok([{ id: 'a1', when: '2026-12-01T00:00:00Z', action: { type: 'add', result: true }, actor: { email: 'me@x.io', ip: '1.2.3.4' }, resource: { type: 'dns' } }]);
      return fail(404);
    },
  };
}

async function setup(world = freshWorld()) {
  const repos = memoryRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false' });
  const db = fakeDb();
  const app = await buildServer({ withDb: false, repos, config, db, crypto: createCrypto({ masterKey: 'e'.repeat(64) }), connectorOverrides: { rest: fakeRest(world) } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  const events = [];
  app.modules.bus.onAny((e) => { if (e.moduleId === 'cloudflare') events.push(e); });
  const mk = async (name, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'cloudflare', name, config: { instanceName: name, apiToken: TOKEN, accountId: ACC, pollingIntervalSec: 60, ...extra } } });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const client = async () => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  const call = (inst, method, path, headers = admin, payload) => app.inject({ method, url: `/api/modules/cloudflare/instances/${inst.id}${path}`, headers, payload });
  return { app, db, admin, viewer, mk, client, call, events, world };
}
const out = (r) => JSON.parse(r.content[0].text);

test('manifeste : chargé sans erreur', async () => {
  const { app } = await setup();
  const entry = app.modules.registry.get('cloudflare');
  assert.equal(entry.status, 'loaded', String(entry.error));
});

test('validation des enregistrements, erreurs bornées, noms DDNS', () => {
  assert.deepEqual(D.buildBody({ type: 'a', name: 'home', content: '1.2.3.4' }, 'example.com'), { type: 'A', name: 'home.example.com', content: '1.2.3.4', ttl: 1 });
  assert.equal(D.buildBody({ type: 'A', name: '@', content: '1.2.3.4', proxied: true, ttl: 300 }, 'example.com').ttl, 1); // proxy = TTL auto
  assert.equal(D.buildBody({ type: 'TXT', name: 't', content: 'v=spf1 -all' }, 'example.com').content, '"v=spf1 -all"');
  assert.deepEqual(D.buildBody({ type: 'MX', name: '@', content: 'mx.example.com', priority: 10 }, 'example.com').priority, 10);
  assert.deepEqual(D.buildBody({ type: 'SRV', name: '_sip._tcp', content: '5 5060 sip.example.com', priority: 10 }, 'example.com').data, { priority: 10, weight: 5, port: 5060, target: 'sip.example.com' });
  assert.deepEqual(D.buildBody({ type: 'CAA', name: '@', content: '0 issue "letsencrypt.org"' }, 'example.com').data, { flags: 0, tag: 'issue', value: 'letsencrypt.org' });
  for (const bad of [{ type: 'A', name: 'x', content: '999.1.1.1' }, { type: 'A', name: 'x', content: '1.2.3.4', ttl: 30 }, { type: 'AAAA', name: 'x', content: '1.2.3.4' }, { type: 'MX', name: 'x', content: 'm.example.com' },
    { type: 'TXT', name: 'x', content: 'a', proxied: true }, { type: 'ZZZ', name: 'x', content: 'a' }, { type: 'A', name: 'bad name', content: '1.2.3.4' }, { type: 'TXT', name: 'x', content: 'a\nb' }]) {
    assert.throws(() => D.buildBody(bad, 'example.com'), (e) => /^(invalid|not)_/.test(e.code), JSON.stringify(bad));
  }
  assert.equal(mapError(401, null), 'AUTH'); assert.equal(mapError(403, null), 'FORBIDDEN'); assert.equal(mapError(429, null), 'RATE_LIMIT'); assert.equal(mapError(403, { errors: [{ code: 1034, message: 'Maximum queryable time period for the free plan is 6h' }] }), 'period_limit'); assert.equal(mapError(403, { errors: [{ code: 1034, message: 'Query Type is not available for your plan' }] }), 'plan_limit');
  assert.equal(mapError(400, { errors: [{ code: 81057 }] }), 'duplicate_record'); assert.equal(mapError(400, { errors: [{ code: 1004, message: 'leak' }] }), 'cf_1004');
  assert.deepEqual(parseNames('Home.Example.com, nas.example.com\nbad name,home.example.com.'), ['home.example.com', 'nas.example.com']);
  assert.throws(() => Z.SETTINGS && (() => { throw Object.assign(new Error('x'), { code: 'ok' }); })(), { code: 'ok' });
  assert.equal(D.previewBind('www 300 IN A 1.2.3.4 ; c\n$ORIGIN x\n@ IN TXT "v"\n').length, 2);
});

test('collecte : snapshot, aucun secret, alerte jeton refusé', async () => {
  const { mk, call, events, db, world, app, admin, viewer } = await setup();
  const inst = await mk('CF-1');
  assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'ok');
  const { snapshot: s } = (await call(inst, 'GET', '/latest')).json();
  assert.deepEqual([s.counts.zones, s.counts.records, s.counts.tunnels, s.counts.tunnelsDown], [1, 2, 1, 0]);
  const raw = JSON.stringify([s, events.map((e) => e.payload), db.cols.get('mod_cloudflare_actions')?.rows ?? []]);
  assert.equal(raw.includes(TOKEN), false); assert.equal(raw.includes('REMOTE TEXT'), false);
  assert.equal((await app.inject({ method: 'GET', url: `/api/instances/${inst.id}`, headers: admin })).json().config.apiToken, '********');
  assert.equal((await call(inst, 'POST', '/refresh', viewer)).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/latest', viewer)).statusCode, 200);
  world.tunnels[0].status = 'down'; await call(inst, 'POST', '/refresh'); await call(inst, 'POST', '/refresh');
  assert.equal(events.filter((e) => e.type === 'cloudflare.tunnel.down').length, 1);
  world.forceStatus = 403; assert.equal((await call(inst, 'POST', '/refresh')).json().status, 'down');
  assert.equal(events.filter((e) => e.type === 'cloudflare.down').length, 1);
  assert.equal((await call(inst, 'GET', '/latest')).json().snapshot.error, 'FORBIDDEN');
});

test('DNS : CRUD via routes, doublon refusé, audit sans secret, viewer en lecture seule', async () => {
  const { mk, call, events, world, viewer } = await setup();
  const inst = await mk('CF-2');
  const list = (await call(inst, 'GET', '/zones/example.com/records?type=A')).json();
  assert.equal(list.zone, 'example.com'); assert.equal(list.records.length, 1);
  const created = await call(inst, 'POST', '/zones/example.com/records', undefined, { type: 'A', name: 'nas', content: '192.0.2.10', ttl: 120 });
  assert.equal(created.statusCode, 200, created.body);
  assert.equal(world.records.at(-1).name, 'nas.example.com');
  assert.equal((await call(inst, 'POST', '/zones/example.com/records', undefined, { type: 'A', name: 'nas', content: '192.0.2.10' })).statusCode, 409);
  assert.equal((await call(inst, 'POST', '/zones/example.com/records', undefined, { type: 'A', name: 'x', content: 'pas-une-ip' })).statusCode, 400);
  const id = created.json().id;
  const upd = await call(inst, 'PATCH', `/zones/${ZID}/records/${id}`, undefined, { content: '192.0.2.11' });
  assert.equal(upd.json().before.content, '192.0.2.10'); assert.equal(upd.json().after.content, '192.0.2.11');
  assert.equal((await call(inst, 'DELETE', `/zones/example.com/records/${id}`)).statusCode, 200);
  assert.equal(world.records.some((r) => r.id === id), false);
  assert.equal((await call(inst, 'DELETE', `/zones/example.com/records/${id}`)).statusCode, 404);
  assert.equal((await call(inst, 'POST', '/zones/example.com/records', viewer, { type: 'A', name: 'v', content: '1.2.3.4' })).statusCode, 403);
  assert.equal((await call(inst, 'GET', '/zones/inconnue.org/records')).statusCode, 404);
  assert.deepEqual(events.filter((e) => e.type === 'cloudflare.record-changed').map((e) => e.payload.op), ['create', 'update', 'delete']);
  const audit = JSON.stringify(events.filter((e) => e.type === 'cloudflare.action').map((e) => e.payload));
  assert.match(audit, /record\.create/); assert.match(audit, /example\.com\/A:nas\.example\.com/); assert.equal(audit.includes(TOKEN), false);
});

test('réglages, cache, analytics, tunnels, sécurité', async () => {
  const { mk, call, world } = await setup();
  const inst = await mk('CF-3');
  const st = (await call(inst, 'GET', '/zones/example.com/settings')).json();
  assert.equal(st.settings.ssl, 'full'); assert.equal(st.dnssec, 'disabled');
  assert.equal((await call(inst, 'PUT', '/zones/example.com/settings/security_level', undefined, { value: 'under_attack' })).statusCode, 200);
  assert.equal(world.settings.security_level, 'under_attack');
  assert.equal((await call(inst, 'PUT', '/zones/example.com/settings/security_level', undefined, { value: 'nope' })).statusCode, 400);
  assert.equal((await call(inst, 'PUT', '/zones/example.com/settings/evil', undefined, { value: 'on' })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/zones/example.com/purge', undefined, { everything: true })).statusCode, 200);
  assert.deepEqual(world.purged[0], { purge_everything: true });
  assert.equal((await call(inst, 'POST', '/zones/example.com/purge', undefined, { everything: true, urls: ['https://a.b/c'] })).statusCode, 400);
  assert.equal((await call(inst, 'POST', '/zones/example.com/purge', undefined, { urls: ['javascript:1'] })).statusCode, 400);
  const an = (await call(inst, 'GET', '/zones/example.com/analytics')).json();
  assert.equal(an.total, 42); assert.deepEqual(an.byType[0], { key: 'A', count: 30 }); assert.equal(an.limited, false);
  world.freePlan = true; // offre gratuite : 24 h refusées (403 / 1034) → repli automatique sur 6 h
  const lim = (await call(inst, 'GET', '/zones/example.com/analytics?hours=24')).json();
  assert.deepEqual([lim.limited, lim.hours, lim.requestedHours, lim.total], [true, 6, 24, 42]);
  assert.equal(lim.byType, null); assert.ok(Array.isArray(lim.byResponseCode)); // dimension payante signalée, le reste s'affiche
  assert.equal((await call(inst, 'GET', '/zones/example.com/analytics?hours=6')).json().limited, false);
  assert.equal((await call(inst, 'GET', '/tunnels')).json().tunnels[0].status, 'healthy');
  assert.equal((await call(inst, 'GET', '/zones/example.com/firewall')).json().accessRules[0].value, '192.0.2.1');
  assert.equal((await call(inst, 'GET', '/audit-log')).json().entries[0].actor, 'me@x.io');
});

test('DDNS : met à jour seulement ce qui diffère, ne crée rien, événements sur transitions', async () => {
  const { mk, call, events, world } = await setup();
  const inst = await mk('CF-4', { ddnsEnabled: true, ddnsRecords: 'home.example.com\nabsent.example.com' });
  let r = (await call(inst, 'POST', '/ddns/run', undefined, {})).json();
  assert.equal(world.records[0].content, '203.0.113.7');
  assert.deepEqual(r.results.map((x) => x.status), ['updated', 'not_found']);
  assert.equal(world.records.some((x) => x.name === 'absent.example.com'), false);
  r = (await call(inst, 'POST', '/ddns/run', undefined, {})).json();
  assert.deepEqual(r.results.map((x) => x.status), ['unchanged', 'not_found']);
  assert.equal(events.filter((e) => e.type === 'cloudflare.ddns.updated').length, 1);
  assert.equal(events.filter((e) => e.type === 'cloudflare.ddns.failed').length, 1); // une seule fois
  world.ip = '203.0.113.9';
  assert.equal((await call(inst, 'POST', '/ddns/run', undefined, { dryRun: true })).json().results[0].status, 'would_update');
  assert.equal(world.records[0].content, '203.0.113.7'); // dry-run : rien d'écrit
  world.records.push({ id: '9'.repeat(32), type: 'A', name: 'absent.example.com', content: '198.51.100.9', ttl: 1, proxiable: true });
  await call(inst, 'POST', '/ddns/run', undefined, {});
  assert.equal(events.filter((e) => e.type === 'cloudflare.ddns.recovered').length, 1); // l'enregistrement manquant est apparu
});

test('test-connection : jeton saisi ou stocké, erreur bornée, admin seulement', async () => {
  const { mk, app, admin, viewer } = await setup();
  const inst = await mk('CF-5');
  const post = (payload, h = admin) => app.inject({ method: 'POST', url: '/api/modules/cloudflare/test-connection', headers: h, payload });
  assert.deepEqual((await post({ apiToken: TOKEN })).json().zoneCount, 1);
  assert.equal((await post({ instanceId: inst.id, apiToken: '********' })).json().ok, true);
  assert.equal((await post({ apiToken: 'mauvais-jeton' })).json().error, 'AUTH');
  assert.equal((await post({})).json().error, 'AUTH');
  assert.equal((await post({ apiToken: TOKEN }, viewer)).statusCode, 403);
});

test('MCP : outils déclarés, lecture, écriture bénigne vs destructive', async () => {
  const { mk, client, world } = await setup();
  const inst = await mk('CF-6');
  const c = await client();
  const tools = (await c.listTools()).tools.filter((t) => t.name.startsWith('cloudflare_'));
  assert.ok(tools.length >= 17, String(tools.length));
  const ann = Object.fromEntries(tools.map((t) => [t.name, t.annotations ?? {}]));
  assert.equal(ann.cloudflare_list_zones.readOnlyHint, true); assert.equal(ann.cloudflare_delete_dns_record.destructiveHint, true);
  const zones = out(await c.callTool({ name: 'cloudflare_list_zones', arguments: { instanceId: inst.id } }));
  assert.equal(zones.zones[0].name, 'example.com');
  const created = out(await c.callTool({ name: 'cloudflare_create_dns_record', arguments: { instanceId: inst.id, zone: 'example.com', type: 'TXT', name: '_test', content: 'hello' } }));
  assert.equal(created.ok, true); assert.equal(world.records.at(-1).content, '"hello"');
  const status = out(await c.callTool({ name: 'cloudflare_get_status', arguments: { instanceId: inst.id } }));
  assert.equal(status.counts.zones, 1); assert.equal(JSON.stringify(status).includes(TOKEN), false);
  const bad = await c.callTool({ name: 'cloudflare_delete_dns_record', arguments: { instanceId: inst.id, zone: 'example.com', recordId: 'z'.repeat(32) } });
  assert.equal(bad.isError, true);
});
