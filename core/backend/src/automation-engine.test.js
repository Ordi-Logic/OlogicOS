// Moteur d'automatisation : unités pures + intégration (loader réel, faux module émetteur, base Mongo factice).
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
import { resolveString, resolveDeep, parsePath, TemplateError } from '../../../modules-pro/automation-engine/backend/template.js';
import { compare, inTimeWindow, evaluate } from '../../../modules-pro/automation-engine/backend/conditions.js';
import { parseCron, nextAfter, nextRuns } from '../../../modules-pro/automation-engine/backend/cron.js';
import { validateRule, isBlockedHost } from '../../../modules-pro/automation-engine/backend/validate.js';
import { redact } from '../../../modules-pro/automation-engine/backend/redact.js';
import { runAction } from '../../../modules-pro/automation-engine/backend/actions.js';

const ROOT = 'root-key-0123456789-abcdefghij';
const REAL = fileURLToPath(new URL('../../../modules-pro/automation-engine', import.meta.url));
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });
const waitFor = async (fn, ms = 3000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout waitFor'); await new Promise((r) => setTimeout(r, 15)); } };

// ── Unités pures ──────────────────────────────────────────────────────────────────────────────────────
test('template : types préservés, interpolation, injections refusées, variable inconnue', () => {
  const scope = { trigger: { payload: { ip: '10.0.0.5', n: 7, list: [{ a: 1 }], t: { x: 1 } }, instanceId: 'i1' }, steps: { s1: { output: { v: 3 } } }, rule: {}, now: 'N' };
  assert.equal(resolveString('{{trigger.payload.n}}', scope), 7);
  assert.equal(resolveString('ip={{trigger.payload.ip}} n={{trigger.payload.n}}', scope), 'ip=10.0.0.5 n=7');
  assert.equal(resolveString('{{trigger.payload.list[0].a}}', scope), 1);
  assert.equal(resolveString('{{steps.s1.output.v}}', scope), 3);
  assert.deepEqual(resolveDeep({ a: ['{{trigger.instanceId}}', 1], b: { c: '{{trigger.payload.n}}' } }, scope), { a: ['i1', 1], b: { c: 7 } });
  assert.throws(() => resolveString('{{trigger.payload.nope}}', scope), { code: 'UNKNOWN_VARIABLE' });
  assert.equal(resolveString('x{{trigger.payload.nope}}y', scope, { strict: false }), 'xy');
  for (const bad of ['{{trigger.__proto__.x}}', '{{trigger.constructor}}', '{{process.env.X}}', '{{trigger.payload.ip.length()}}', '{{ 1+1 }}', '{{trigger["a"]}}']) {
    assert.throws(() => resolveString(bad, scope), (e) => e instanceof TemplateError, bad);
  }
  assert.equal(resolveString('{{trigger.payload.ip.length}}', scope, { strict: false }), ''); // pas de propriété héritée (string)
  assert.throws(() => parsePath('a.b'), { code: 'BAD_ROOT' });
  assert.throws(() => resolveDeep(JSON.parse('{"__proto__":"x"}'), scope), { code: 'BAD_KEY' });
});

test('conditions : opérateurs, plage horaire passant minuit, AND/OR, mcp lecture', async () => {
  assert.ok(compare('gt', 33, 32) && !compare('gt', '5', 32) && compare('gt', '40', '32') && !compare('gt', 'abc', 1));
  assert.ok(compare('eq', 'CRITICAL', 'CRITICAL') && compare('eq', false, false) && compare('neq', false, true) && compare('eq', 5, '5'));
  assert.ok(compare('contains', 'hello', 'ell') && compare('contains', [1, 2], 2) && compare('in', 'b', 'a, b') && compare('exists', 0, true) && compare('exists', undefined, false));
  assert.ok(compare('startsWith', 'abc', 'a') && compare('endsWith', 'abc', 'c') && !compare('regex', 'a', 'a'));
  const at = (h, m) => new Date(2026, 0, 1, h, m);
  assert.ok(inTimeWindow('22:00', '06:00', at(23, 0)) && inTimeWindow('22:00', '06:00', at(5, 59)) && !inTimeWindow('22:00', '06:00', at(6, 0)) && !inTimeWindow('22:00', '06:00', at(12, 0)));
  assert.ok(inTimeWindow('08:00', '18:00', at(8, 0)) && !inTimeWindow('08:00', '18:00', at(18, 0)));
  const scope = { trigger: { payload: { temperature: 40, severity: 'CRITICAL', isTrusted: false, i: 'x1' } } };
  const g = (operator, ...items) => ({ operator, items });
  const p = (path, op, value) => ({ kind: 'payload', path, op, value });
  assert.equal((await evaluate(g('AND', p('temperature', 'gt', 32), p('severity', 'eq', 'CRITICAL'), p('isTrusted', 'eq', false)), scope)).pass, true);
  assert.equal((await evaluate(g('AND', p('temperature', 'gt', 32), p('severity', 'eq', 'LOW')), scope)).pass, false);
  assert.equal((await evaluate(g('OR', p('temperature', 'lt', 1), p('severity', 'eq', 'CRITICAL')), scope)).pass, true);
  assert.equal((await evaluate(g('AND', g('OR', p('temperature', 'lt', 1), p('severity', 'eq', 'CRITICAL')), p('temperature', 'gte', 40)), scope)).pass, true);
  assert.equal((await evaluate(g('AND'), scope)).pass, true);
  let called;
  const mcp = { kind: 'mcp', toolName: 't', instanceId: '{{trigger.payload.i}}', arguments: { a: 1 }, path: 'host.isTrusted', op: 'eq', value: false };
  const r = await evaluate(g('AND', mcp), scope, { callTool: async (n, a) => { called = [n, a]; return { found: true, value: { host: { isTrusted: false } } }; } });
  assert.equal(r.pass, true); assert.deepEqual(called, ['t', { a: 1, instanceId: 'x1' }]);
  assert.equal((await evaluate(g('AND', mcp), scope, { callTool: async () => ({ found: true, isError: true, message: 'boom' }) })).pass, false);
});

test('cron : champs, listes, pas, jour/semaine, erreurs', () => {
  assert.throws(() => parseCron('* * *'), { message: 'CRON_INVALID' });
  assert.throws(() => parseCron('61 * * * *'), { message: 'CRON_INVALID' });
  assert.throws(() => parseCron('*/0 * * * *'), { message: 'CRON_INVALID' });
  const from = new Date(2026, 11, 12, 10, 7, 30); // sam. 12/12/2026 10:07:30
  assert.deepEqual(nextAfter('0 3 * * *', from), new Date(2026, 11, 13, 3, 0));
  assert.deepEqual(nextAfter('*/15 * * * *', from), new Date(2026, 11, 12, 10, 15));
  assert.deepEqual(nextAfter('0 3 * * 0', from), new Date(2026, 11, 13, 3, 0)); // dimanche
  assert.deepEqual(nextAfter('30 9 1 1 *', from), new Date(2027, 0, 1, 9, 30));
  assert.deepEqual(nextAfter('0 0 * * 7', from), new Date(2026, 11, 13, 0, 0)); // 7 = dimanche
});

test('validation de règle : bornes, secrets, SSRF, stepId, outils inconnus', () => {
  const ok = { name: 'r', trigger: { type: 'manual' }, actions: [{ stepId: 'a', type: 'delay', seconds: 5 }] };
  assert.deepEqual(validateRule(ok).errors, []);
  assert.ok(validateRule({ ...ok, actions: [{ stepId: 'a', type: 'delay', seconds: 9999 }] }).errors.length);
  assert.ok(validateRule({ ...ok, actions: [{ stepId: 'A b', type: 'delay', seconds: 5 }] }).errors.length);
  assert.ok(validateRule({ ...ok, actions: [ok.actions[0], ok.actions[0]] }).errors.some((e) => e.includes('duplicate')));
  assert.ok(validateRule({ ...ok, trigger: { type: 'schedule', cron: 'x' } }).errors.length);
  assert.ok(validateRule({ ...ok, trigger: { type: 'schedule', cron: '* * * * *', everySec: 60 } }).errors.length);
  assert.ok(validateRule({ ...ok, cooldownSec: -1 }).errors.length);
  assert.ok(validateRule({ ...ok, actions: [{ stepId: 'h', type: 'http_webhook', method: 'POST', url: 'http://169.254.169.254/x' }] }).errors.some((e) => e.includes('blocked_host')));
  assert.ok(validateRule({ ...ok, actions: [{ stepId: 'h', type: 'http_webhook', method: 'POST', url: 'http://{{trigger.payload.h}}/x' }] }).errors.length);
  assert.ok(validateRule({ ...ok, actions: [{ stepId: 't', type: 'mcp_tool', toolName: 'automation_engine_trigger_rule', instanceId: 'x' }] }).errors.some((e) => e.includes('forbidden_tool')));
  const catalog = { events: new Set(['a.b']), tools: new Map() };
  assert.ok(validateRule({ ...ok, enabled: true, trigger: { type: 'module_event', eventType: 'zz.yy' } }, catalog).errors.some((e) => e.includes('unknown_event')));
  assert.deepEqual(validateRule({ ...ok, enabled: false, trigger: { type: 'module_event', eventType: 'zz.yy' } }, catalog).errors, []);
  assert.ok(isBlockedHost('127.0.0.1') && isBlockedHost('localhost') && isBlockedHost('169.254.1.1') && !isBlockedHost('192.168.1.10') && !isBlockedHost('discord.com'));
  assert.deepEqual(redact({ apiKey: 'k', a: { password: 'p', ok: 1 } }), { apiKey: '********', a: { password: '********', ok: 1 } });
});

// ── Intégration ───────────────────────────────────────────────────────────────────────────────────────
function fakeDb() {
  const cols = new Map();
  const cmp = (d, k, v) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) return ('$gte' in v ? d[k] >= v.$gte : true) && ('$lt' in v ? d[k] < v.$lt : true);
    return d[k] instanceof Date && v instanceof Date ? +d[k] === +v : d[k] === v;
  };
  const match = (d, f) => Object.entries(f).every(([k, v]) => cmp(d, k, v));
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
  return { collection: (n) => { if (!cols.has(n)) cols.set(n, make()); return cols.get(n); }, listCollections: () => ({ toArray: async () => [] }), cols };
}

const EMITTER = {
  manifest: { id: 'emitter', version: '1.0.0', apiVersion: 1, category: 'test', name: 'emitter', instanceConfig: { schema: [] }, events: ['emitter.alert'], mcp: { tools: [
    { name: 'emitter_do', description: 'écrit', destructive: false, handler: 'doIt', inputSchema: { type: 'object', properties: { n: { type: 'integer' }, reemit: { type: 'boolean' }, fail: { type: 'boolean' } }, additionalProperties: false } },
    { name: 'emitter_read', description: 'lit', handler: 'readIt', readOnly: true, inputSchema: { type: 'object', properties: { ip: { type: 'string' } }, additionalProperties: false } },
  ] } },
  code: `
export async function register(ctx) {
  globalThis.__emitterCalls = [];
  ctx.router.get('/perms', async () => ({ onAny: typeof ctx.events.onAny, catalog: typeof ctx.catalog, causality: typeof ctx.causality, mcp: typeof ctx.mcp }));
  ctx.router.post('/open', async () => ({ leaked: true }));
  ctx.router.post('/emit', async (req) => { ctx.events.emit('emitter.alert', req.body.payload ?? {}, { instanceId: req.body.instanceId, severity: 'warning' }); return { ok: true }; });
  return { mcp: {
    doIt: async (args, c) => { globalThis.__emitterCalls.push(args); if (args.fail) throw new Error('boom'); if (args.reemit) ctx.events.emit('emitter.alert', { n: (args.n ?? 0) + 1 }, { instanceId: c.instance.id }); return { done: true, n: args.n ?? null }; },
    readIt: async (args) => ({ host: { isTrusted: args.ip === '1.1.1.1' } }),
  } };
}`,
};

let modDir;
before(async () => {
  modDir = await mkdtemp(path.join(tmpdir(), 'ologicos-auto-'));
  await cp(REAL, path.join(modDir, 'automation-engine'), { recursive: true });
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
  const inst = (await app.inject({ url: '/api/instances?moduleId=emitter', headers: admin })).statusCode === 200 ? null : null;
  const e = (await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'emitter', name: 'em1', config: {} } })).json();
  const B = '/api/modules/automation-engine';
  const api = async (method, p, payload, headers = admin) => { const r = await app.inject({ method, url: `${B}${p}`, headers, payload }); return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null }; };
  const emit = (payload = {}) => app.inject({ method: 'POST', url: '/api/modules/emitter/emit', headers: admin, payload: { payload, instanceId: e.id } });
  const engine = app.modules.registry.get('automation-engine').ctx.engine;
  const runs = (q = '') => api('GET', `/runs${q}`).then((r) => r.body);
  const mkRule = async (over = {}) => {
    const r = await api('POST', '/rules', { name: 'r', enabled: true, cooldownSec: 0, trigger: { type: 'module_event', eventType: 'emitter.alert' }, actions: [{ stepId: 'a', type: 'mcp_tool', toolName: 'emitter_do', instanceId: e.id, arguments: { n: '{{trigger.payload.n}}' } }], ...over });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const client = async (key = ROOT) => {
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  void inst;
  return { app, repos, db, admin, viewer, e, api, emit, engine, runs, mkRule, url, client };
}

test('instance unique semée au démarrage, 2e création et suppression refusées', async () => {
  const { app, admin } = await setup();
  const list = (await app.inject({ url: '/api/instances', headers: admin })).json().filter((i) => i.moduleId === 'automation-engine');
  assert.equal(list.length, 1);
  const again = await app.inject({ method: 'POST', url: '/api/instances', headers: admin, payload: { moduleId: 'automation-engine', name: 'autre', config: {} } });
  assert.equal(again.statusCode, 409);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/instances/${list[0].id}`, headers: admin })).statusCode, 409);
});

test('événement → conditions → outil MCP ; variables typées ; run journalisé', async () => {
  const { api, emit, mkRule, runs } = await setup();
  const { rule } = await mkRule({ conditions: { operator: 'AND', items: [{ kind: 'payload', path: 'n', op: 'gt', value: 5 }] } });
  await emit({ n: 2 }); // condition fausse
  await emit({ n: 9 });
  const r = await waitFor(async () => (await runs()).find((x) => x.status === 'success'));
  assert.deepEqual(globalThis.__emitterCalls.map((c) => c.n), [9]); // entier préservé
  assert.equal(r.steps[0].status, 'ok'); assert.equal(r.steps[0].input.n, 9);
  assert.ok((await runs()).some((x) => x.status === 'skipped_condition'));
  const rr = (await api('GET', `/rules/${rule.id}`)).body;
  assert.equal(rr.stats.runs, 1);
});

test('cooldown et coupe-circuit horaire', async () => {
  const { emit, mkRule, runs } = await setup();
  await mkRule({ cooldownSec: 60 });
  await emit({ n: 1 }); await emit({ n: 2 }); await emit({ n: 3 });
  await waitFor(async () => (await runs()).some((x) => x.status === 'skipped_cooldown') && (await runs()).some((x) => x.status === 'success'));
  assert.equal((await runs()).filter((x) => x.status === 'success').length, 1);
  const s2 = await setup();
  await s2.mkRule({ cooldownSec: 0, maxExecutionsPerHour: 2 });
  for (let i = 0; i < 4; i++) { await s2.emit({ n: i }); await new Promise((r) => setTimeout(r, 40)); }
  await waitFor(async () => (await s2.runs()).some((x) => x.status === 'skipped_rate_limit'));
  assert.equal((await s2.runs()).filter((x) => x.status === 'success').length, 2);
});

test('anti-boucle : la causalité traverse l\'outil MCP et stoppe à executionDepthLimit', async () => {
  const { emit, mkRule, runs } = await setup();
  await mkRule({ executionDepthLimit: 2, maxExecutionsPerHour: 100, actions: [{ stepId: 'a', type: 'mcp_tool', toolName: 'emitter_do', instanceId: '{{trigger.instanceId}}', arguments: { n: '{{trigger.payload.n}}', reemit: true } }] });
  await emit({ n: 0 });
  await waitFor(async () => (await runs()).some((x) => x.status === 'skipped_depth'));
  const all = await runs();
  assert.deepEqual(all.filter((x) => x.status === 'success').map((x) => x.depth).sort(), [0, 1, 2]);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal((await runs()).filter((x) => x.status === 'success').length, 3);
});

test('onError stop|continue, statuts partial/failed, notification, delay', async () => {
  const { api, mkRule, runs, e, app } = await setup();
  const fail = { stepId: 'f', type: 'mcp_tool', toolName: 'emitter_do', instanceId: e.id, arguments: { fail: true } };
  const okStep = { stepId: 'o', type: 'delay', seconds: 1 };
  const cont = (await mkRule({ name: 'c', trigger: { type: 'manual' }, actions: [{ ...fail, onError: 'continue' }, { stepId: 'n', type: 'notification', severity: 'warning', title: 'T {{rule.name}}', message: 'm' }] })).rule;
  const stop = (await mkRule({ name: 's', trigger: { type: 'manual' }, actions: [fail, okStep] })).rule;
  const notes = []; app.modules.bus.on('automation-engine.notification', (ev) => notes.push(ev));
  await api('POST', `/rules/${cont.id}/run`, {}); await api('POST', `/rules/${stop.id}/run`, {});
  const r = await waitFor(async () => { const x = await runs(); return x.filter((y) => y.status !== 'running').length >= 2 && x; });
  const byRule = Object.fromEntries(r.map((x) => [x.ruleName, x]));
  assert.equal(byRule.c.status, 'partial'); assert.equal(byRule.c.steps[1].status, 'ok');
  assert.equal(byRule.s.status, 'failed'); assert.equal(byRule.s.steps.length, 1); assert.equal(byRule.s.steps[0].error, 'boom');
  assert.equal(notes[0].payload.title, 'T c'); assert.equal(notes[0].severity, 'warning');
});

test('dry-run : aucune action exécutée, étapes résolues et validées', async () => {
  const { api, mkRule, e } = await setup();
  const { rule } = await mkRule({ enabled: false, trigger: { type: 'manual' }, actions: [
    { stepId: 'a', type: 'mcp_tool', toolName: 'emitter_do', instanceId: e.id, arguments: { n: 3 } },
    { stepId: 'b', type: 'mcp_tool', toolName: 'emitter_do', instanceId: e.id, arguments: { n: 'pas un entier' } },
    { stepId: 'c', type: 'notification', severity: 'info', title: 't' }, { stepId: 'd', type: 'delay', seconds: 300 },
  ] });
  const before = globalThis.__emitterCalls.length;
  const r = await api('POST', `/rules/${rule.id}/dry-run`, {});
  assert.equal(r.status, 200); assert.equal(r.body.status, 'dry_run'); assert.equal(r.body.dryRun, true);
  assert.deepEqual(r.body.steps.map((s) => s.status), ['would_run', 'error', 'would_run', 'would_run']);
  assert.match(r.body.steps[1].error, /INVALID_ARGUMENTS/);
  assert.equal(globalThis.__emitterCalls.length, before);
});

test('webhook : route publique par jeton, 404 uniforme, reste protégée sinon', async () => {
  const { app, api, mkRule, runs, admin } = await setup();
  const created = await mkRule({ trigger: { type: 'webhook' }, actions: [{ stepId: 'n', type: 'notification', severity: 'info', title: 'hook {{trigger.payload.x}}' }] });
  assert.ok(created.hookToken && created.hookPath);
  assert.equal(created.rule.trigger.tokenHash, undefined);
  const call = (token, body) => app.inject({ method: 'POST', url: `/api/modules/automation-engine/hooks/${token}`, payload: body });
  assert.equal((await call(created.hookToken, { x: 'ok' })).statusCode, 202);
  const r = await waitFor(async () => (await runs()).find((x) => x.status === 'success'));
  assert.equal(r.trigger.type, 'webhook'); assert.equal(r.steps[0].input.title, 'hook ok');
  assert.equal((await call('a'.repeat(43), {})).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/modules/automation-engine/rules' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/modules/automation-engine/rules/x/run', payload: {} })).statusCode, 401);
  // jeton tourné : l'ancien ne marche plus
  const rot = await api('POST', `/rules/${created.rule.id}/rotate-token`, {});
  assert.equal((await call(created.hookToken, {})).statusCode, 404);
  assert.equal((await call(rot.body.hookToken, {})).statusCode, 202);
  void admin;
});

test('secrets http_webhook : chiffrés au repos, masqués, conservés si ******** renvoyé', async () => {
  const { api, db, mkRule } = await setup();
  const url = 'https://hooks.example.com/api/webhooks/SECRET123';
  const { rule } = await mkRule({ trigger: { type: 'manual' }, actions: [{ stepId: 'h', type: 'http_webhook', method: 'POST', url, headers: { Authorization: 'Bearer TOPSECRET' }, body: { a: 1 } }] });
  const raw = JSON.stringify(db.cols.get('mod_automation_engine_rules').rows);
  assert.ok(!raw.includes('SECRET123') && !raw.includes('TOPSECRET'));
  const got = (await api('GET', `/rules/${rule.id}`)).body;
  assert.equal(got.actions[0].url, '********'); assert.equal(got.actions[0].headers.Authorization, '********'); assert.equal(got.actions[0].host, 'hooks.example.com');
  assert.ok(!JSON.stringify(got).includes('SECRET123'));
  const put = await api('PUT', `/rules/${rule.id}`, { ...got, name: 'renommée' });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.ok(!db.cols.get('mod_automation_engine_rules').rows.some((r) => JSON.stringify(r).includes('********')));
  // un secret masqué sans valeur précédente est refusé
  const bad = await api('POST', '/rules', { name: 'x', trigger: { type: 'manual' }, actions: [{ stepId: 'h', type: 'http_webhook', method: 'POST', url: '********' }] });
  assert.equal(bad.status, 400);
});

test('droits : viewer en lecture seule ; admin crée ; modèles clonés désactivés et incomplets', async () => {
  const { api, viewer, mkRule } = await setup();
  assert.equal((await api('GET', '/rules', undefined, viewer)).status, 200);
  assert.equal((await api('POST', '/rules', { name: 'x' }, viewer)).status, 403);
  const { rule } = await mkRule({ trigger: { type: 'manual' } });
  assert.equal((await api('POST', `/rules/${rule.id}/run`, {}, viewer)).status, 403);
  assert.equal((await api('POST', '/rules', { name: '' })).status, 400);
  const bps = (await api('GET', '/blueprints')).body;
  assert.equal(bps.length, 4);
  for (const bp of bps) {
    const c = await api('POST', `/blueprints/${bp.id}/clone`, { lang: 'en' });
    assert.equal(c.status, 201, JSON.stringify(c.body)); assert.equal(c.body.rule.enabled, false);
  }
  const rules = (await api('GET', '/rules')).body;
  const t = rules.find((r) => r.blueprintId === 'rack-temperature');
  const en = await api('POST', `/rules/${t.id}/toggle`, { enabled: true });
  assert.equal(en.status, 422); assert.ok(en.body.details.some((d) => d.includes('placeholder')));
  const shutdown = rules.find((r) => r.blueprintId === 'safe-emergency-shutdown');
  assert.equal((await api('POST', `/rules/${shutdown.id}/toggle`, { enabled: true })).status, 409); // confirmation requise
});

test('cron : le tick déclenche à l\'échéance, une seule fois', async () => {
  const { api, engine, mkRule, runs } = await setup();
  let t = new Date(2026, 11, 12, 2, 59, 0).getTime();
  engine.setClock(() => t);
  await mkRule({ trigger: { type: 'schedule', cron: '0 3 * * *' }, actions: [{ stepId: 'n', type: 'notification', severity: 'info', title: 'cron' }] });
  await engine.tick();
  t += 30_000; await engine.tick();
  assert.equal((await runs()).length, 0);
  t += 31_000; await engine.tick(); await engine.tick();
  await waitFor(async () => (await runs()).find((x) => x.status === 'success'));
  assert.equal((await runs()).length, 1);
  assert.equal((await api('GET', '/rules')).body[0].nextRunAt, new Date(2026, 11, 13, 3, 0).toISOString());
});

test('MCP : outils exposés, clé lecture seule limitée aux outils de lecture, trigger dry-run', async () => {
  const s = await setup();
  const { client, mkRule, app, admin } = s;
  const { rule } = await mkRule({ trigger: { type: 'manual' }, actions: [{ stepId: 'n', type: 'notification', severity: 'info', title: 't' }] });
  const c = await client();
  const names = (await c.listTools()).tools.map((x) => x.name);
  for (const n of ['automation_engine_list_rules', 'automation_engine_toggle_rule', 'automation_engine_trigger_rule', 'automation_engine_get_recent_runs']) assert.ok(names.includes(n), n);
  const key = (await app.inject({ method: 'POST', url: '/api/mcp-keys', headers: admin, payload: { name: 'ro' } })).json().key;
  const ro = (await (await client(key)).listTools()).tools.map((x) => x.name).filter((n) => n.startsWith('automation_engine_'));
  assert.deepEqual(ro.sort(), ['automation_engine_get_catalog', 'automation_engine_get_recent_runs', 'automation_engine_get_rule', 'automation_engine_list_rules', 'automation_engine_preview_schedule']);
  for (const n of ['automation_engine_save_rule', 'automation_engine_delete_rule']) assert.ok(names.includes(n) && !ro.includes(n), n);
  const inst = (await app.inject({ url: '/api/instances', headers: admin })).json().find((i) => i.moduleId === 'automation-engine');
  const out = (r) => JSON.parse(r.content[0].text);
  const list = out(await c.callTool({ name: 'automation_engine_list_rules', arguments: { instanceId: inst.id } }));
  assert.equal(list[0].id, rule.id);
  const dry = out(await c.callTool({ name: 'automation_engine_trigger_rule', arguments: { instanceId: inst.id, ruleId: rule.id, dryRun: true } }));
  assert.equal(dry.status, 'dry_run');
  const real = out(await c.callTool({ name: 'automation_engine_trigger_rule', arguments: { instanceId: inst.id, ruleId: rule.id } }));
  assert.ok(real.runId);
  await waitFor(async () => (await s.runs()).some((x) => x.status === 'success'));
  const recent = out(await c.callTool({ name: 'automation_engine_get_recent_runs', arguments: { instanceId: inst.id, status: 'success' } }));
  assert.equal(recent[0].ruleId, rule.id);
});

test('moindre privilège : sans permission, ni onAny ni catalogue ni causalité ; route non déclarée = JWT exigé', async () => {
  const { app, admin } = await setup();
  const perms = (await app.inject({ url: '/api/modules/emitter/perms', headers: admin })).json();
  assert.deepEqual(perms, { onAny: 'undefined', catalog: 'undefined', causality: 'undefined', mcp: 'undefined' });
  assert.equal((await app.inject({ method: 'POST', url: '/api/modules/emitter/open', payload: {} })).statusCode, 401);
});

test('actions du hub : notify / send_email / store_file — validation, dry-run, exécution, erreurs génériques', async () => {
  const base = { name: 'r', trigger: { type: 'manual' } };
  const good = [
    { stepId: 'n', type: 'notify', instanceId: 'discord-ops', severity: 'critical', title: 'T {{trigger.type}}', message: 'm' },
    { stepId: 'e', type: 'send_email', to: 'a@x.io', subject: 'S', body: 'B' },
    { stepId: 'f', type: 'store_file', instanceId: 'gdrive-1', path: 'auto/x', filename: 'r-{{trigger.type}}.json', content: '{}', contentType: 'application/json' },
  ];
  assert.deepEqual(validateRule({ ...base, actions: good }).errors, []);
  for (const bad of [
    { stepId: 'n', type: 'notify', severity: 'nope', title: 'T' }, { stepId: 'n', type: 'notify', severity: 'info', title: '' }, { stepId: 'n', type: 'notify', severity: 'info', title: 'T', instanceId: 'A B' },
    { stepId: 'e', type: 'send_email', subject: '' }, { stepId: 'f', type: 'store_file', filename: '../x' }, { stepId: 'f', type: 'store_file', filename: 'a', path: 'a/../b' }, { stepId: 'f', type: 'store_file', filename: 'a', contentType: 'application/x-evil' },
  ]) assert.ok(validateRule({ ...base, actions: [bad] }).errors.length, JSON.stringify(bad));

  const calls = [];
  const ctx = { integrations: {
    notify: async (o) => { calls.push(['notify', o]); return o.instanceId === 'bad' ? { ok: false, code: 'DISABLED' } : { ok: true }; },
    email: { send: async (o) => { calls.push(['email', o]); return { ok: true }; } },
    storage: { upload: async (o) => { calls.push(['upload', o]); if (o.instanceId === 'down') throw Object.assign(new Error('secret-host'), { code: 'CONNECT' }); return { id: 'x', path: `${o.path}/${o.filename}`, size: o.bufferOrStream.length }; } },
  } };
  const scope = { trigger: { type: 'manual' } };
  const run = { id: 'run1', ruleId: 'rule1', depth: 0 };
  const [n, e, f] = good.map((g) => ({ onError: 'stop', name: '', ...g }));
  assert.equal((await runAction(n, scope, { ...run, dryRun: true }, ctx)).status, 'would_run');
  assert.equal(calls.length, 0);
  assert.equal((await runAction(n, scope, run, ctx)).status, 'ok');
  assert.deepEqual([calls[0][1].instanceId, calls[0][1].severity, calls[0][1].title], ['discord-ops', 'critical', 'T manual']);
  assert.equal((await runAction({ ...n, instanceId: 'bad' }, scope, run, ctx)).error, 'DISABLED');
  assert.equal((await runAction({ ...n, instanceId: '' }, scope, run, ctx)).status, 'ok'); assert.equal(calls.at(-1)[1].instanceId, undefined); // défaut de la catégorie
  assert.equal((await runAction(e, scope, run, ctx)).status, 'ok'); assert.equal(calls.at(-1)[1].hud.message, 'B');
  const up = await runAction(f, scope, run, ctx);
  assert.equal(up.status, 'ok'); assert.equal(up.output.path, 'auto/x/r-manual.json'); assert.equal(calls.at(-1)[1].contentType, 'application/json');
  const fail = await runAction({ ...f, instanceId: 'down' }, scope, run, ctx);
  assert.equal(fail.error, 'CONNECT'); assert.ok(!JSON.stringify(fail).includes('secret-host'));
  assert.equal((await runAction(n, scope, run, {})).error, 'INTEGRATIONS_UNAVAILABLE');
  assert.equal((await runAction({ ...f, content: 'x'.repeat(5) }, scope, run, ctx)).status, 'ok');
});

test('action generate_report : validation, dry-run, appel de report_builder_generate (causalité, erreurs génériques)', async () => {
  const base = { name: 'r', trigger: { type: 'manual' } };
  const step = { stepId: 'rep', type: 'generate_report', instanceId: 'rb1', templateId: 'tpl1', periodDays: 30, includeAiSummary: true, deliver: true };
  const ok = validateRule({ ...base, actions: [step] });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.rule.actions[0], { stepId: 'rep', name: '', onError: 'stop', type: 'generate_report', instanceId: 'rb1', templateId: 'tpl1', periodDays: 30, includeAiSummary: true, deliver: true });
  for (const bad of [{ ...step, templateId: '' }, { ...step, periodDays: 0 }, { ...step, periodDays: 91 }, { ...step, instanceId: 'A B' }]) {
    assert.ok(validateRule({ ...base, actions: [bad] }).errors.length, JSON.stringify(bad));
  }
  assert.ok(validateRule({ ...base, enabled: true, actions: [{ ...step, instanceId: '' }] }).errors.some((e) => e.endsWith('instanceId: required')), 'instance obligatoire à l\'activation');

  const calls = [];
  const ctx = {
    causality: { run: (_c, fn) => fn() },
    mcp: { callTool: async (name, args, o) => { calls.push([name, args, o.actor]); return args.templateId === 'boom' ? { found: true, isError: true, message: 'TIMEOUT' } : { found: true, value: { archiveId: 'a1', status: 'ok' } }; } },
  };
  const run = { id: 'run1', ruleId: 'rule1', depth: 0, tools: new Map([['report_builder_generate', {}]]) };
  const full = { onError: 'stop', name: '', ...step };
  const dry = await runAction(full, { trigger: {} }, { ...run, dryRun: true }, ctx);
  assert.equal(dry.status, 'would_run'); assert.deepEqual(calls, []);
  const r = await runAction(full, { trigger: {} }, run, ctx);
  assert.equal(r.status, 'ok'); assert.deepEqual(r.raw, { archiveId: 'a1', status: 'ok' });
  assert.deepEqual(calls[0], ['report_builder_generate', { instanceId: 'rb1', templateId: 'tpl1', periodDays: 30, includeAiSummary: true, deliver: true }, 'rule:rule1']);
  assert.equal((await runAction({ ...full, templateId: 'boom' }, { trigger: {} }, run, ctx)).status, 'error');
  assert.equal((await runAction(full, { trigger: {} }, { ...run, tools: new Map() }, ctx)).error, 'REPORT_BUILDER_UNAVAILABLE');
});

test('nextRuns : prochaines occurrences d\'une expression cron, null si invalide', () => {
  const n = nextRuns('*/15 * * * *', 3);
  assert.equal(n.length, 3); assert.ok(n.every((d, i) => i === 0 || Date.parse(d) - Date.parse(n[i - 1]) === 900_000));
  assert.equal(nextRuns('pas un cron', 3), null); assert.equal(nextRuns('61 * * * *', 3), null);
});
