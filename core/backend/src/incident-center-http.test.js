// Centre d'incidents sur le vrai chargeur : manifeste valide, instance unique, événements du bus → incidents, RBAC, MCP.
import { test, afterEach, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';
import { createCrypto } from './crypto/index.js';
import { hashPassword } from './auth/password.js';
import { memoryRepos } from './test-helpers.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const REAL = fileURLToPath(new URL('../../../modules/incident-center', import.meta.url));
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });
const waitFor = async (fn, ms = 3000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout waitFor'); await new Promise((r) => setTimeout(r, 15)); } };

function fakeDb() {
  const cols = new Map();
  const cmp = (v, q) => (q && typeof q === 'object' && !(q instanceof Date) ? ('$gte' in q ? v >= q.$gte : true) && ('$lt' in q ? v < q.$lt : true) : v === q);
  const match = (d, f) => Object.entries(f).every(([k, q]) => cmp(d[k], q));
  const make = () => {
    const rows = [];
    return {
      rows, createIndex: async () => 'ok',
      find: (f = {}, o = {}) => {
        let r = rows.filter((d) => match(d, f));
        const [[sk, sd] = []] = Object.entries(o.sort ?? {});
        if (sk) r = [...r].sort((a, b) => (a[sk] > b[sk] ? 1 : a[sk] < b[sk] ? -1 : 0) * sd);
        if (o.limit) r = r.slice(0, o.limit);
        return { toArray: async () => r.map((x) => structuredClone(x)) };
      },
      findOne: async (f) => { const r = rows.find((d) => match(d, f)); return r ? structuredClone(r) : null; },
      insertOne: async (d) => { rows.push(structuredClone(d)); return {}; },
      deleteMany: async (f) => { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], f)) rows.splice(i, 1); return {}; },
      updateMany: async (f, u) => { let n = 0; for (const d of rows.filter((x) => match(x, f))) { Object.assign(d, structuredClone(u.$set)); n++; } return { modifiedCount: n }; },
      updateOne: async (f, u, o = {}) => {
        let d = rows.find((x) => match(x, f));
        if (!d) { if (!o.upsert) return { matchedCount: 0 }; d = { ...Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v !== 'object')) }; rows.push(d); }
        Object.assign(d, structuredClone(u.$set ?? {}));
        return { matchedCount: 1 };
      },
    };
  };
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, listCollections: () => ({ toArray: async () => [] }) };
}

const EMITTER = {
  manifest: { id: 'emitter', version: '1.0.0', apiVersion: 1, name: 'emitter', instanceConfig: { schema: [] }, events: ['emitter.down', 'emitter.recovered'] },
  code: `export async function register(ctx) {
  ctx.router.post('/emit', async (req) => { ctx.events.emit(req.body.type, req.body.payload ?? {}, { instanceId: req.body.instanceId, severity: req.body.severity ?? 'warning' }); return { ok: true }; });
  return {};
}`,
};

let modDir;
before(async () => {
  modDir = await mkdtemp(path.join(tmpdir(), 'ologicos-inc-'));
  await cp(REAL, path.join(modDir, 'incident-center'), { recursive: true });
  await mkdir(path.join(modDir, 'emitter', 'backend'), { recursive: true });
  await writeFile(path.join(modDir, 'emitter', 'module.json'), JSON.stringify(EMITTER.manifest));
  await writeFile(path.join(modDir, 'emitter', 'backend', 'index.js'), EMITTER.code);
});
after(() => rm(modDir, { recursive: true, force: true }));

async function setup() {
  const repos = memoryRepos(); const db = fakeDb();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MCP_API_KEY: ROOT, SCHEDULER_ENABLED: 'false', MODULES_DIR: modDir });
  const app = await buildServer({ withDb: false, repos, db, config, crypto: createCrypto({ masterKey: 'e'.repeat(64) }) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanups.push(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const login = async (email) => ({ authorization: `Bearer ${(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken}` });
  const admin = await login('admin@x.io'); const viewer = await login('viewer@x.io');
  const e = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'emitter', name: 'em1', config: {} } })).json();
  const api = async (method, p, payload, headers = admin) => { const r = await app.inject({ method, url: `/api/modules/incident-center${p}`, headers, payload }); return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null }; };
  const emit = (type, payload = {}, severity) => app.inject({ method: 'POST', url: '/api/modules/emitter/emit', headers: admin, payload: { type, payload, instanceId: e.id, severity } });
  const client = async () => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ROOT}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  return { app, admin, viewer, e, api, emit, client };
}

test('module chargé, instance unique, bus → incident → acquittement → rétablissement', async () => {
  const { app, admin, api, emit } = await setup();
  assert.equal(app.modules.registry.get('incident-center').status, 'loaded', app.modules.registry.get('incident-center').error);
  assert.equal((await app.inject({ url: '/api/instances', headers: admin })).json().filter((i) => i.moduleId === 'incident-center').length, 1);
  await emit('emitter.down', { host: 'srv1' });
  await emit('emitter.down', { host: 'srv1' });
  const list = await waitFor(async () => { const l = (await api('GET', '/incidents')).body; return l.length && l[0].occurrenceCount === 2 ? l : null; });
  assert.equal(list[0].severity, 'critical');
  const id = list[0].id;
  assert.equal((await api('POST', `/incidents/${id}/ack`, { note: 'pris en charge' })).body.status, 'acknowledged');
  assert.equal((await api('POST', `/incidents/${id}/snooze`, { minutes: 7 })).status, 400);
  const detail = (await api('GET', `/incidents/${id}`)).body;
  assert.ok(detail.timeline.some((t) => t.type === 'acknowledged' && t.note === 'pris en charge'));
  assert.equal((await api('GET', '/summary')).body.critical, 1);
  await emit('emitter.recovered', { host: 'srv1' }, 'info');
  await waitFor(async () => (await api('GET', '/incidents')).body.length === 0);
  assert.equal((await api('GET', '/history')).body.length, 1);
  assert.equal((await api('GET', `/incidents/${id}`)).body.status, 'resolved');
  assert.equal((await api('GET', '/incidents/inexistant')).status, 404);
});

test('RBAC : viewer en lecture seule, politiques réservées aux admins, validation stricte', async () => {
  const { api, viewer } = await setup();
  assert.equal((await api('GET', '/summary', undefined, viewer)).status, 200);
  assert.equal((await api('POST', '/maintenances/quick', { moduleId: 'x', durationMinutes: 5 }, viewer)).status, 403);
  assert.equal((await api('POST', '/policies', { name: 'p', steps: [] }, viewer)).status, 403);
  const bad = await api('POST', '/policies', { name: 'p', steps: [{ afterMin: 0, channel: 'sms', integrationId: 'x' }] });
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'invalid_policy');
  const ok = await api('POST', '/policies', { name: 'NOC', lang: 'en', steps: [{ afterMin: 0, channel: 'notification', integrationId: 'discord' }, { afterMin: 10, channel: 'email', integrationId: 'smtp', to: 'noc@x.io' }] });
  assert.equal(ok.status, 200); assert.equal(ok.body.steps[1].afterMin, 10);
  assert.equal((await api('PUT', `/policies/${ok.body.id}`, { name: 'NOC2', steps: [{ afterMin: 5, channel: 'notification', integrationId: 'd' }] })).body.name, 'NOC2');
  assert.equal((await api('DELETE', `/policies/${ok.body.id}`)).status, 200);
  assert.equal((await api('DELETE', `/policies/${ok.body.id}`)).status, 404);
  const m = await api('POST', '/maintenances', { name: 'MAJ', kind: 'recurring', recurrence: { daysOfWeek: [1], startTime: '22:00', durationMin: 60 }, target: { moduleId: 'emitter' } });
  assert.equal(m.status, 200); assert.equal(m.body.nextStart !== null, true);
  assert.equal((await api('POST', '/maintenances', { name: 'x', kind: 'once', start: 'nope', end: 'nope' })).status, 400);
  assert.equal((await api('GET', '/maintenances')).body.length, 1);
});

test('maintenance immédiate : l\'alerte suivante est supprimée, sans escalade', async () => {
  const { api, emit } = await setup();
  assert.equal((await api('POST', '/maintenances/quick', { moduleId: 'emitter', durationMinutes: 30, reason: 'MAJ' })).body.state, 'active');
  await emit('emitter.down', { host: 'a' });
  const l = await waitFor(async () => { const r = (await api('GET', '/incidents')).body; return r.length ? r : null; });
  assert.equal(l[0].status, 'suppressed');
  assert.equal((await api('GET', '/summary')).body.suppressed, 1);
});

test('MCP : 5 outils avec drapeaux, maintenance destructive, acquittement', async () => {
  const { emit, client, api } = await setup();
  const c = await client();
  const tools = Object.fromEntries((await c.listTools()).tools.filter((t) => t.name.startsWith('incident_center_')).map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(tools).sort(), ['incident_center_acknowledge', 'incident_center_create_maintenance', 'incident_center_get_active', 'incident_center_get_details', 'incident_center_get_stats']);
  assert.equal(tools.incident_center_get_active.annotations?.readOnlyHint, true);
  assert.equal(tools.incident_center_get_details.annotations?.readOnlyHint, true);
  assert.equal(tools.incident_center_create_maintenance.annotations?.destructiveHint, true);
  await emit('emitter.down', { host: 'srv9' });
  await waitFor(async () => (await api('GET', '/incidents')).body.length);
  const instanceId = (await api('GET', '/summary')).status && JSON.parse((await c.callTool({ name: 'ologicos_list_instances', arguments: { moduleId: 'incident-center' } })).content[0].text)[0].instanceId;
  const act = JSON.parse((await c.callTool({ name: 'incident_center_get_active', arguments: { instanceId } })).content[0].text);
  assert.equal(act.count, 1);
  const ack = JSON.parse((await c.callTool({ name: 'incident_center_acknowledge', arguments: { instanceId, incidentId: act.incidents[0].id, note: 'copilot' } })).content[0].text);
  assert.equal(ack.status, 'acknowledged');
  assert.equal((await c.callTool({ name: 'incident_center_acknowledge', arguments: { instanceId, incidentId: 'nope' } })).isError, true);
});
