// Tests du module (node --test) : aucun MongoDB requis, faux `withDb` / faux Db. Aucun import du cœur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as V from './validate.js';
import { withTlsParams, codeOf } from './client.js';
import { buildSnapshot, collect } from './collect.js';
import { summarizePlan } from './admin.js';
import { assertWritable, createRoutes } from './routes.js';
import * as mcp from './mcp.js';
import { stateOf, forget } from './state.js';

const code = (fn) => { try { fn(); return 'no-error'; } catch (e) { return e.code; } };
const acode = (p) => p.then(() => 'no-error', (e) => e.code ?? e.message);
const URI = 'mongodb://admin:SuperSecret@10.0.0.1:27017/?authSource=admin';

test('manifeste : connecteur mongo, URI chiffrée, readOnlyMode vrai par défaut, outils MCP destructifs (écriture + kill)', () => {
  const m = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'));
  const f = Object.fromEntries(m.instanceConfig.schema.map((x) => [x.key, x]));
  assert.deepEqual(m.connectors, ['mongo']);
  assert.equal(f.connectionUri.type, 'secret'); assert.equal(f.connectionUri.encrypted, true);
  assert.equal(f.readOnlyMode.default, true); assert.equal(f.pollingIntervalSec.min, 10); assert.equal(f.pollingIntervalSec.max, 3600);
  for (const t of m.mcp.tools) assert.match(t.name, /^mongodb_manager_/);
  assert.equal(m.mcp.tools.filter((t) => t.readOnly === true && !t.internal).length, 5);
  assert.deepEqual(m.mcp.tools.filter((t) => t.internal).map((t) => [t.name, t.readOnly]), [['mongodb_manager_report_extract', true], ['mongodb_manager_report_introspect', true]]);
  assert.deepEqual(m.mcp.tools.filter((t) => t.destructive === true).map((t) => t.name), ['mongodb_manager_run_write_operation', 'mongodb_manager_kill_operation']);
  assert.ok(m.mcp.tools.find((t) => t.name.endsWith('run_readonly_query')).inputSchema.properties.limit.maximum === 25);
});

test('validation : opérateurs et étapes dangereux refusés, limites imposées', () => {
  assert.throws(() => V.parseJson('{"$where":"1"}'), { code: 'invalid_input' });
  assert.throws(() => V.parseJson('{"a":{"$function":{}}}'), { code: 'invalid_input' });
  assert.throws(() => V.parseJson('pas du json'), { code: 'invalid_input' });
  assert.throws(() => V.parseJson('[1]'), { code: 'invalid_input' });
  assert.throws(() => V.parseJson(`{"a":"${'x'.repeat(70_000)}"}`), { code: 'invalid_input' });
  assert.equal(V.parseJson('{"_id":{"$oid":"507f1f77bcf86cd799439011"}}')._id.constructor.name, 'ObjectId');
  assert.throws(() => V.buildPipeline('[{"$out":"x"}]', 100), { code: 'invalid_input' });
  assert.throws(() => V.buildPipeline('[{"$merge":{"into":"x"}}]', 100), { code: 'invalid_input' });
  assert.throws(() => V.buildPipeline('[{"$facet":{"a":[{"$out":"x"}]}}]', 100), { code: 'invalid_input' });
  assert.throws(() => V.buildPipeline('[{"$lookup":{"from":"system.users","as":"u","localField":"a","foreignField":"b"}}]', 100), { code: 'invalid_input' });
  assert.throws(() => V.buildPipeline('[{"$group":{"_id":null,"f":{"$accumulator":{}}}}]', 100), { code: 'invalid_input' });
  assert.deepEqual(V.buildPipeline('[{"$match":{"a":1}}]', 100).at(-1), { $limit: 100 });
  assert.deepEqual(V.buildPipeline('[{"$limit":5}]', 100), [{ $limit: 5 }]);
  assert.deepEqual(V.buildPipeline('[{"$limit":500}]', 100).at(-1), { $limit: 100 });
  assert.equal(V.clampInt(999, 1, 100, 20), 100); assert.equal(V.clampInt(undefined, 1, 100, 20), 20);
  assert.throws(() => V.clampInt('x', 1, 100, 20), { code: 'invalid_input' });
  assert.throws(() => V.checkSort('{"a":2}'), { code: 'invalid_input' });
  assert.throws(() => V.checkDbName('a$b'), { code: 'invalid_input' });
  assert.throws(() => V.checkCollName('system.users'), { code: 'invalid_input' });
  assert.equal(V.canReadDb('admin', 'operator'), false); assert.equal(V.canReadDb('admin', 'admin'), true); assert.equal(V.canReadDb('app', 'operator'), true);
  assert.throws(() => V.buildIndex({ keys: '{"a":"bogus"}' }), { code: 'invalid_input' });
  assert.throws(() => V.buildIndex({ keys: '{"a":1}', options: { background: false, evil: 1 } }), { code: 'invalid_input' });
  const idx = V.buildIndex({ keys: '{"a":1,"b":-1}', options: { unique: true, expireAfterSeconds: 60 } });
  assert.equal(idx.options.unique, true); assert.equal(idx.options.expireAfterSeconds, 60);
  assert.equal(V.checkOpid(12), 12); assert.equal(V.checkOpid('shard1:99'), 'shard1:99');
  assert.throws(() => V.checkOpid('1; drop'), { code: 'invalid_input' });
  assert.deepEqual(V.redact({ find: 'users', filter: { email: 'a@b.c', n: 3 }, $db: 'app' }), { find: 'users', filter: { email: '?', n: '?' }, $db: 'app' });
});

test('URI : TLS porté par les paramètres, erreurs en codes sans secret', () => {
  assert.equal(withTlsParams(URI, {}), URI);
  assert.match(withTlsParams(URI, { tlsEnabled: true }), /tls=true/);
  assert.match(withTlsParams(URI, { allowInvalidCertificates: true }), /tlsAllowInvalidCertificates=true/);
  assert.match(withTlsParams('mongodb://h:27017', { tlsEnabled: true }), /^mongodb:\/\/h:27017\/\?tls=true$/);
  assert.equal(code(() => withTlsParams('http://x', {})), 'invalid_target');
  assert.equal(codeOf({ code: 13 }), 'AUTH'); assert.equal(codeOf({ codeName: 'MaxTimeMSExpired' }), 'TIMEOUT'); assert.equal(codeOf({ code: 'CONNECT' }), 'CONNECT');
  assert.equal(codeOf(new Error(`boom ${URI}`)), 'error');
});

test('explain : IXSCAN vs COLLSCAN, documents examinés, durée', () => {
  const ix = summarizePlan({ queryPlanner: { winningPlan: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'a_1' } } }, executionStats: { nReturned: 1, totalDocsExamined: 1, totalKeysExamined: 1, executionTimeMillis: 2 } });
  assert.equal(ix.stage, 'IXSCAN'); assert.equal(ix.usesIndex, true); assert.equal(ix.collScan, false); assert.equal(ix.indexName, 'a_1'); assert.equal(ix.executionTimeMillis, 2);
  const cs = summarizePlan({ queryPlanner: { winningPlan: { stage: 'COLLSCAN' } }, executionStats: { nReturned: 3, totalDocsExamined: 1000, totalKeysExamined: 0, executionTimeMillis: 9 } });
  assert.equal(cs.stage, 'COLLSCAN'); assert.equal(cs.collScan, true); assert.equal(cs.totalDocsExamined, 1000);
  const agg = summarizePlan({ stages: [{ $cursor: { queryPlanner: { winningPlan: { queryPlan: { stage: 'COLLSCAN' } } }, executionStats: { nReturned: 2, totalDocsExamined: 5, executionTimeMillis: 1 } } }] });
  assert.equal(agg.stage, 'COLLSCAN'); assert.equal(agg.nReturned, 2);
});

const okc = (v) => ({ ok: true, v });
function raw({ lag = 0, memberUp = true, current = 10, available = 90, opcounters = { insert: 0, query: 0, update: 0, delete: 0, command: 0, getmore: 0 }, repl = true } = {}) {
  const t = new Date('2026-01-01T00:00:10Z');
  return {
    ss: okc({ version: '7.0.5', uptime: 100, process: 'mongod', host: 'h', storageEngine: { name: 'wiredTiger' }, connections: { current, available }, mem: { resident: 100, virtual: 900 }, opcounters, network: { bytesIn: 1000, bytesOut: 2000 }, wiredTiger: { cache: { 'bytes currently in the cache': 500, 'maximum bytes configured': 1000, 'tracked dirty pages in the cache': 3 } } }),
    hello: okc({ isWritablePrimary: true, setName: 'rs0' }),
    repl: repl ? okc({ set: 'rs0', members: [{ name: 'a:27017', stateStr: 'PRIMARY', health: 1, optimeDate: t, self: true }, { name: 'b:27017', stateStr: 'SECONDARY', health: memberUp ? 1 : 0, optimeDate: new Date(t - lag * 1000) }] }) : { ok: false, code: 'error' },
    dbs: okc({ databases: [{ name: 'app', sizeOnDisk: 1000 }] }), stats: { app: okc({ dataSize: 400, storageSize: 300, indexSize: 50, collections: 2, objects: 10 }) },
    ops: okc([{ opid: 7, ns: 'app.users', op: 'query', secs: 5, waiting: false, planSummary: 'COLLSCAN', command: { find: 'users' } }, { opid: 8, ns: 'app.x', op: 'query', secs: 0, waiting: false }]), slowOpSec: 2,
  };
}

test('snapshot : ops/s par delta, cache, replica set, lag, alertes', () => {
  const a = buildSnapshot(raw(), { now: 1_000_000 });
  assert.equal(a.snapshot.ops.insert, null, 'premier tick sans delta');
  assert.equal(a.snapshot.cache.pct, 50); assert.equal(a.snapshot.connections.pct, 10); assert.equal(a.snapshot.role, 'PRIMARY');
  assert.equal(a.snapshot.status, 'ok'); assert.equal(a.snapshot.slowOps.length, 1); assert.equal(a.snapshot.totals.objects, 10);
  const b = buildSnapshot(raw({ opcounters: { insert: 100, query: 50, update: 0, delete: 0, command: 10, getmore: 0 }, lag: 30, current: 90, available: 10 }), { prev: a.next, now: 1_010_000, cfg: { replLagWarnSec: 10, connUsagePct: 85 } });
  assert.equal(b.snapshot.ops.insert, 10); assert.equal(b.snapshot.ops.query, 5);
  assert.equal(b.snapshot.replicaSet.maxLagSec, 30);
  assert.deepEqual(b.snapshot.alerts.map((x) => x.kind).sort(), ['connections-high', 'replication-lag']);
  assert.equal(b.snapshot.status, 'degraded');
  const c = buildSnapshot(raw({ memberUp: false }), { now: 1 });
  assert.ok(c.snapshot.alerts.some((x) => x.kind === 'member-down' && x.severity === 'critical'));
  const d = buildSnapshot(raw({ repl: false }), { now: 1 });
  assert.equal(d.snapshot.replicaSet, null, 'standalone : pas d\'erreur');
  const e = buildSnapshot(raw({ opcounters: { insert: 1, query: 0, update: 0, delete: 0, command: 0, getmore: 0 } }), { prev: { at: 0, opcounters: { insert: 99, query: 0, update: 0, delete: 0, command: 0, getmore: 0 }, net: null }, now: 10_000 });
  assert.equal(e.snapshot.ops.insert, null, 'compteur remis à zéro : pas de débit négatif');
});

function fakeCtx({ snap = raw(), fail = null, readOnly = true } = {}) {
  const events = []; const calls = [];
  const mkDb = () => {
    const db = {
      client: null,
      command: async (c) => {
        calls.push(c);
        if (c.serverStatus) return snap.ss.v; if (c.hello) return snap.hello.v; if (c.replSetGetStatus) { if (!snap.repl.ok) throw new Error('not running with --replSet'); return snap.repl.v; }
        if (c.dbStats) return snap.stats.app.v; if (c.currentOp) return { inprog: snap.ops.v.map((o) => ({ opid: o.opid, ns: o.ns, op: o.op, secs_running: o.secs, planSummary: o.planSummary, command: o.command })) };
        if (c.killOp) return { ok: 1 }; if (c.collStats) return { count: 3, size: 100, storageSize: 100, totalIndexSize: 10, nindexes: 1, indexSizes: { _id_: 10 } };
        return { ok: 1 };
      },
      admin: () => ({ listDatabases: async () => snap.dbs.v }),
      listCollections: () => ({ toArray: async () => [{ name: 'users', type: 'collection' }] }),
      collection: (n) => ({
        find: (f, o) => { const cur = { f, o, sort() { return cur; }, skip() { return cur; }, limit(n2) { cur.n = n2; return cur; }, explain: async () => ({ queryPlanner: { winningPlan: { stage: 'COLLSCAN' } }, executionStats: { nReturned: 1, totalDocsExamined: 9, executionTimeMillis: 1 } }), async *[Symbol.asyncIterator]() { for (let i = 0; i < Math.min(cur.n ?? 100, 40); i++) yield { _id: i, n }; }, close: async () => {} }; calls.push({ find: n, f, o }); return cur; },
        indexes: async () => [{ name: '_id_', key: { _id: 1 } }], createIndex: async (k, o) => { calls.push({ createIndex: k, o }); return 'a_1'; }, dropIndex: async (n2) => { calls.push({ dropIndex: n2 }); },
      }),
    };
    db.client = { db: () => db };
    return db;
  };
  return {
    events, calls,
    instance: { id: 'i1', name: 'm', enabled: true, config: { connectionUri: URI, readOnlyMode: readOnly, pollingIntervalSec: 10, slowOpSec: 2 } },
    connectors: { mongo: { withDb: async (target, fn) => { if (fail) throw Object.assign(new Error(`${target.uri} ${fail}`), { code: fail }); calls.push({ target }); return fn(mkDb()); } } },
    events_: null,
    logger: { warn() {} },
    db: null,
    signal: undefined,
  };
}
const withEvents = (c) => { c.events = { emit: (type, payload, opts) => c._events.push({ type, payload, opts }) }; c._events = []; return c; };

test('collecte : événements sur transitions seulement, secrets absents, échecs → degraded puis down puis recovered', async () => {
  forget('i1');
  const c = withEvents(fakeCtx());
  let r = await collect(c.instance, c, { force: true });
  assert.equal(r.status, 'ok');
  const types = c._events.map((e) => e.type);
  assert.ok(types.includes('mongodb-manager.metrics')); assert.ok(types.includes('mongodb-manager.slow-op'));
  await collect(c.instance, c, { force: true });
  assert.equal(c._events.filter((e) => e.type === 'mongodb-manager.slow-op').length, 1, 'pas de répétition');
  assert.ok(!JSON.stringify(c._events).includes('SuperSecret'));
  assert.ok(!JSON.stringify(stateOf('i1').snapshot).includes('SuperSecret'));

  const bad = withEvents(fakeCtx({ fail: 'CONNECT' }));
  bad.instance = c.instance;
  r = await collect(c.instance, bad, { force: true }); assert.equal(r.status, 'degraded');
  r = await collect(c.instance, bad, { force: true }); assert.equal(r.status, 'down');
  r = await collect(c.instance, bad, { force: true }); assert.equal(r.status, 'down');
  assert.equal(bad._events.filter((e) => e.type === 'mongodb-manager.down').length, 1);
  assert.equal(stateOf('i1').snapshot.error, 'CONNECT'); assert.ok(!JSON.stringify(stateOf('i1').snapshot).includes('SuperSecret'));
  c._events.length = 0;
  await collect(c.instance, c, { force: true });
  assert.ok(c._events.some((e) => e.type === 'mongodb-manager.recovered'));
  forget('i1');
});

test('lecture seule : assertWritable refuse sauf readOnlyMode === false explicite', () => {
  assert.equal(code(() => assertWritable({ config: { readOnlyMode: true } })), 'read_only');
  assert.equal(code(() => assertWritable({ config: {} })), 'read_only');
  assert.equal(code(() => assertWritable({})), 'read_only');
  assert.equal(code(() => assertWritable({ config: { readOnlyMode: false } })), 'no-error');
});

/** Monte les vraies routes sur un faux routeur : appelle les handlers directement. */
async function mountRoutes(ctx) {
  const routes = {};
  const mkr = (method) => (path, a, b) => { routes[`${method} ${path}`] = { opts: b ? a : {}, handler: b ?? a }; };
  const router = { get: mkr('GET'), post: mkr('POST'), delete: mkr('DELETE'), put: mkr('PUT'), requireRole: (...roles) => ({ roles }) };
  ctx.router = router; ctx.getInstance = async (id) => { if (id !== 'i1') throw Object.assign(new Error('nf'), { statusCode: 404 }); return ctx.instance; };
  withEvents(ctx);
  await createRoutes(ctx);
  return (key, req) => routes[key].handler({ currentUser: { role: 'admin', id: 'u1' }, query: {}, body: {}, ...req });
}

test('routes : mutations refusées en lecture seule (403), autorisées sinon et auditées ; killOp exige confirmation', async () => {
  const ro = fakeCtx({ readOnly: true });
  const callRo = await mountRoutes(ro);
  const COLL = 'POST /instances/:id/databases/:db/collections/:coll/indexes';
  const p = { id: 'i1', db: 'app', coll: 'users' };
  assert.equal((await callRo(COLL, { params: p, body: { keys: '{"a":1}' } }).catch((e) => e)).statusCode, 403);
  assert.equal((await callRo('DELETE /instances/:id/databases/:db/collections/:coll/indexes/:name', { params: { ...p, name: 'a_1' } }).catch((e) => e)).statusCode, 403);
  assert.equal((await callRo('POST /instances/:id/ops/kill', { params: { id: 'i1' }, body: { opid: 7, confirm: 7 } }).catch((e) => e)).statusCode, 403);
  assert.ok(!ro.calls.some((c) => c.createIndex || c.dropIndex || c.killOp), 'aucune écriture n\'a atteint MongoDB');
  // lecture autorisée en lecture seule
  const q = await callRo('POST /instances/:id/query', { params: { id: 'i1' }, body: { database: 'app', collection: 'users', mode: 'find', filter: '{"a":1}', limit: 500 } });
  assert.equal(q.documents.length, 40); // plafond du faux curseur ; la limite demandée est bornée à 100 par prepare()
  const ex = await callRo('POST /instances/:id/query', { params: { id: 'i1' }, body: { database: 'app', collection: 'users', explain: true } });
  assert.equal(ex.explain.stage, 'COLLSCAN');
  // bases système : réservées aux admins
  const sys = { params: { id: 'i1' }, body: { database: 'admin', collection: 'x' } };
  assert.equal((await callRo('POST /instances/:id/query', { ...sys, currentUser: { role: 'operator' } }).catch((e) => e)).statusCode, 403);
  assert.ok(!(await callRo('POST /instances/:id/query', sys).catch((e) => e)).statusCode);

  const rw = fakeCtx({ readOnly: false });
  const callRw = await mountRoutes(rw);
  const r = await callRw(COLL, { params: p, body: { keys: '{"a":1}', options: { unique: true } } });
  assert.equal(r.name, 'a_1');
  assert.equal((await callRw('DELETE /instances/:id/databases/:db/collections/:coll/indexes/:name', { params: { ...p, name: '_id_' } }).catch((e) => e)).statusCode, 400);
  assert.equal((await callRw('POST /instances/:id/ops/kill', { params: { id: 'i1' }, body: { opid: 7, confirm: 8 } }).catch((e) => e)).statusCode, 400);
  assert.deepEqual(await callRw('POST /instances/:id/ops/kill', { params: { id: 'i1' }, body: { opid: 7, confirm: 7 } }), { opid: 7 });
  assert.ok(rw._events.filter((e) => e.type === 'mongodb-manager.action').length >= 2, 'actions auditées');
  assert.equal((await callRw('POST /instances/:id/query', { params: { id: 'zz' }, body: { database: 'app', collection: 'u' } }).catch((e) => e)).statusCode, 404);
  assert.equal((await callRw('POST /instances/:id/query', { params: { id: 'i1' }, body: { database: 'app', collection: 'u', mode: 'aggregate', pipeline: '[{"$out":"x"}]' } }).catch((e) => e)).statusCode, 400);
});

test('test-connection : version, moteur, rôle ; erreurs en codes', async () => {
  const c = fakeCtx();
  const call = await mountRoutes(c);
  c.connectors.mongo.withDb = async (_t, fn) => fn({ client: { db: () => ({ command: async (x) => (x.buildInfo ? { version: '7.0.5' } : x.hello ? { isWritablePrimary: true, setName: 'rs0' } : x.serverStatus ? { storageEngine: { name: 'wiredTiger' } } : { ok: 1 }) }) } });
  const r = await call('POST /test-connection', { body: { connectionUri: URI } });
  assert.deepEqual({ ok: r.ok, v: r.version, e: r.storageEngine, role: r.role }, { ok: true, v: '7.0.5', e: 'wiredTiger', role: 'PRIMARY' });
  assert.equal((await call('POST /test-connection', { body: { connectionUri: 'http://x' } })).ok, false);
  c.connectors.mongo.withDb = async () => { throw Object.assign(new Error(`down ${URI}`), { code: 'AUTH' }); };
  const f = await call('POST /test-connection', { body: { connectionUri: URI } });
  assert.deepEqual(f, { ok: false, error: 'AUTH' });
  assert.ok(!JSON.stringify(f).includes('SuperSecret'));
});

test('MCP : find plafonné à 25, bases système refusées, erreurs sans secret', async () => {
  forget('i1');
  const c = withEvents(fakeCtx());
  const r = await mcp.runReadonlyQuery({ database: 'app', collection: 'users', filter: { a: 1 }, limit: 25 }, c);
  assert.equal(r.documents.length, 25);
  const r2 = await mcp.runReadonlyQuery({ database: 'app', collection: 'users' }, c);
  assert.equal(r2.documents.length, 25, 'plafond par défaut');
  const ex = await mcp.runReadonlyQuery({ database: 'app', collection: 'users', explain: true }, c);
  assert.equal(ex.explain.collScan, true);
  assert.equal(await acode(mcp.runReadonlyQuery({ database: 'admin', collection: 'x' }, c)), 'FORBIDDEN');
  assert.equal(await acode(mcp.runReadonlyQuery({ database: 'app', collection: 'x', filter: { $where: '1' } }, c)), 'invalid_input');
  const slow = await mcp.analyzeSlowQueries({}, c);
  assert.equal(slow.flagged.length, 1); assert.deepEqual(slow.flagged[0].issues, ['long', 'collscan']);
  assert.deepEqual(slow.flagged[0].command, { find: 'users' });
  const l = await mcp.listDatabasesAndCollections({}, c);
  assert.equal(l.databases[0].collections[0].documents, 3);
  const h = await mcp.getServerHealth({}, c);
  assert.equal(h.version, '7.0.5'); assert.equal(h.readOnlyMode, true); assert.ok(!JSON.stringify(h).includes('SuperSecret'));
  const bad = withEvents(fakeCtx({ fail: 'AUTH' }));
  const err = await mcp.runReadonlyQuery({ database: 'app', collection: 'x' }, bad).catch((e) => e);
  assert.equal(err.message, 'AUTH'); assert.ok(!err.message.includes('SuperSecret'));
  forget('i1');
});

test('MCP kill_operation : lecture seule, opid absent, base système et thread interne refusés sans killOp', async () => {
  const inprog = [
    { opid: 42, op: 'query', ns: 'app.users', secs_running: 1200 },
    { opid: 43, op: 'command', ns: 'admin.$cmd', secs_running: 5 },
    { opid: 44, op: 'update', ns: 'config.system.sessions', secs_running: 5 },
    { opid: 45, op: 'command', ns: '', secs_running: 5 },
  ];
  const make = (readOnly) => {
    const commands = []; const events = [];
    const sub = { command: async (cmd) => { commands.push(cmd); return cmd.currentOp ? { inprog } : { ok: 1 }; } };
    const db = { ...sub, db: () => sub, admin: () => sub, client: { db: () => sub } };
    const ctx = {
      instance: { id: 'k1', name: 'm', config: { connectionUri: 'mongodb://u:SuperSecret@h/x', readOnlyMode: readOnly } },
      connectors: { mongo: { withDb: async (_target, fn) => fn(db) } },
      events: { emit: (type, payload) => events.push(payload) }, db: null, logger: {},
    };
    return { ctx, events, kills: () => commands.filter((x) => x.killOp), commands };
  };
  const fail = (args, ctx) => mcp.killOperation(args, ctx).then(() => 'no-error', (e) => e.message);
  const ro = make(true);
  assert.equal(await fail({ opid: 42 }, ro.ctx), 'read_only');
  assert.deepEqual(ro.commands, []);

  const rw = make(false);
  assert.equal(await fail({ opid: 999 }, rw.ctx), 'NOT_FOUND');
  assert.equal(await fail({ opid: 'x; drop' }, rw.ctx), 'invalid_input');
  for (const opid of [43, 44, 45]) assert.equal(await fail({ opid }, rw.ctx), 'FORBIDDEN', String(opid));
  assert.deepEqual(rw.kills(), []);

  assert.deepEqual(await mcp.killOperation({ opid: 42 }, rw.ctx), { instanceId: 'k1', opid: 42, ns: 'app.users', op: 'query', secs: 1200 });
  assert.deepEqual(rw.kills(), [{ killOp: 1, op: 42 }]);
  assert.equal(rw.events.at(-1).result, 'ok');
  assert.ok(!JSON.stringify(rw.events).includes('SuperSecret'));
});

test('MCP run_write_operation : lecture seule refusée, confirm, filtre non vide, opérateurs de mise à jour, audit sans contenu', async () => {
  const calls = []; const events = [];
  const coll = (name) => ({
    insertMany: async (docs) => { calls.push({ name, insertMany: docs }); return { insertedCount: docs.length }; },
    updateMany: async (f, u) => { calls.push({ name, updateMany: [f, u] }); return { matchedCount: 2, modifiedCount: 2 }; },
    updateOne: async (f, u) => { calls.push({ name, updateOne: [f, u] }); return { matchedCount: 1, modifiedCount: 1 }; },
    deleteOne: async (f) => { calls.push({ name, deleteOne: f }); return { deletedCount: 1 }; },
    deleteMany: async (f) => { calls.push({ name, deleteMany: f }); return { deletedCount: 3 }; },
  });
  const db = { collection: coll, client: { db: () => db } };
  const make = (readOnly) => ({
    instance: { id: 'w1', name: 'm', config: { connectionUri: 'mongodb://u:SuperSecret@h/x', readOnlyMode: readOnly } },
    connectors: { mongo: { withDb: async (_t, fn) => fn(db) } },
    events: { emit: (type, payload) => events.push(payload) }, db: null, logger: {},
  });
  const fail = (args, ctx) => mcp.runWriteOperation(args, ctx).then(() => 'no-error', (e) => e.message);
  const base = { database: 'app', collection: 'users', confirm: true };

  assert.equal(await fail({ ...base, operation: 'delete_one', filter: { a: 1 } }, make(true)), 'read_only');
  const rw = make(false);
  assert.equal(await fail({ ...base, confirm: false, operation: 'delete_one', filter: { a: 1 } }, rw), 'CONFIRM_REQUIRED');
  assert.equal(await fail({ ...base, operation: 'delete_many', filter: {} }, rw), 'invalid_input', 'jamais de suppression sans filtre');
  assert.equal(await fail({ ...base, operation: 'update_many', filter: {}, update: { $set: { a: 1 } } }, rw), 'invalid_input', 'jamais de mise à jour sans filtre');
  assert.equal(await fail({ ...base, operation: 'update_one', filter: { a: 1 }, update: { a: 2 } }, rw), 'invalid_input', 'remplacement refusé : opérateurs $ obligatoires');
  assert.equal(await fail({ ...base, operation: 'delete_one', filter: { $where: 'sleep(1)' } }, rw), 'invalid_input');
  assert.equal(await fail({ ...base, database: 'admin', operation: 'delete_one', filter: { a: 1 } }, rw), 'FORBIDDEN');
  assert.deepEqual(calls, []);

  assert.deepEqual(await mcp.runWriteOperation({ ...base, operation: 'insert_one', document: { a: 1 } }, rw), { instanceId: 'w1', database: 'app', collection: 'users', operation: 'insert_one', insertedCount: 1 });
  assert.deepEqual(await mcp.runWriteOperation({ ...base, operation: 'update_many', filter: { a: 1 }, update: { $set: { a: 2 } } }, rw), { instanceId: 'w1', database: 'app', collection: 'users', operation: 'update_many', matchedCount: 2, modifiedCount: 2 });
  assert.equal((await mcp.runWriteOperation({ ...base, operation: 'delete_many', filter: { a: 2 } }, rw)).deletedCount, 3);
  assert.ok(events.some((e) => e.result === 'ok'));
  assert.ok(!JSON.stringify(events).includes('SuperSecret'));
});
