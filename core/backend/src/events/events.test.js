import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { io as connect } from 'socket.io-client';
import { buildServer } from '../server.js';
import { loadConfig } from '../config/env.js';
import { createCrypto } from '../crypto/index.js';
import { hashPassword } from '../auth/password.js';
import { createBus } from './bus.js';
import { parseDuration } from './duration.js';

// ---------- Module fictif piloté par globalThis.__ticker ----------
const manifest = {
  id: 'ticker', version: '1.0.0', apiVersion: 1, category: 'test', name: 'ticker',
  instanceConfig: { schema: [{ key: 'host', type: 'string', default: 'h' }] },
  jobs: [{ id: 'tick', handler: 'tick', defaultInterval: '20ms', configurable: true }],
  events: ['ticker.tick'],
};
const code = `
export async function register() {
  return { jobs: { tick: async (inst, ctx, { signal }) => {
    const s = globalThis.__ticker;
    s.calls.push({ id: inst.id, at: Date.now() });
    s.running++; s.maxRunning = Math.max(s.maxRunning, s.running);
    try {
      if (s.hang) await new Promise((res) => signal.addEventListener('abort', () => { s.aborted = true; res(); }));
      if (s.slow) await new Promise((r) => setTimeout(r, s.slow));
      if (s.fail) throw new Error('nope');
      ctx.events.emit('ticker.tick', { n: s.calls.length }, { instanceId: inst.id });
      return s.result;
    } finally { s.running--; }
  } }, mcp: {} };
}`;
let dir;
const reset = () => { globalThis.__ticker = { calls: [], running: 0, maxRunning: 0, fail: false, hang: false, slow: 0, result: undefined, aborted: false }; };
const state = () => globalThis.__ticker;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ologicos-ev-'));
  await mkdir(path.join(dir, 'ticker', 'backend'), { recursive: true });
  await writeFile(path.join(dir, 'ticker', 'module.json'), JSON.stringify(manifest));
  await writeFile(path.join(dir, 'ticker', 'backend', 'index.js'), code);
});
after(() => rm(dir, { recursive: true, force: true }));

const apps = [];
afterEach(async () => { while (apps.length) await apps.pop().close(); });

// ---------- Repos en mémoire ----------
function memRepos() {
  const users = []; const insts = []; const jobs = []; const events = [];
  let n = 0;
  const pick = (f) => (x) => Object.entries(f).every(([k, v]) => !v || x[k] === v);
  return {
    users: {
      count: async () => users.length,
      findByEmail: async (e) => users.find((u) => u.email === e) ?? null,
      findById: async (id) => users.find((u) => String(u._id) === String(id)) ?? null,
      create: async (d) => { const u = { _id: `u${++n}`, tokenVersion: 0, locale: 'fr', theme: 't', ...d }; users.push(u); return u; },
      touchLogin: async () => {}, bumpTokenVersion: async () => {},
    },
    refreshTokens: { insert: async () => {}, consume: async () => null, deleteByHash: async () => {}, deleteAllForUser: async () => {} },
    instances: {
      newId: () => `i${++n}`,
      insert: async (d) => { insts.push(structuredClone(d)); },
      findById: async (id) => insts.find((i) => i._id === id) ?? null,
      findByName: async (m, name) => insts.find((i) => i.moduleId === m && i.name === name) ?? null,
      list: async (f = {}) => insts.filter(pick(f)),
      update: async (id, { set, unset }) => {
        const i = insts.find((x) => x._id === id);
        for (const [k, v] of Object.entries(set)) { const [a, b] = k.split('.'); b ? (i[a][b] = v) : (i[a] = v); }
        for (const k of Object.keys(unset)) { const [a, b] = k.split('.'); delete i[a][b]; }
        return structuredClone(i);
      },
      delete: async (id) => { const i = insts.findIndex((x) => x._id === id); if (i >= 0) insts.splice(i, 1); },
      setStatus: async (id, status, seen) => { const i = insts.find((x) => x._id === id); if (i) { i.status = status; if (seen) i.lastSeenAt = seen; } },
      _all: insts,
    },
    moduleDefinitions: { replaceAll: async () => {} },
    jobs: {
      ensure: async ({ moduleId, instanceId, jobId, intervalMs }) => {
        let j = jobs.find((x) => x.moduleId === moduleId && x.instanceId === instanceId && x.jobId === jobId);
        if (!j) { j = { _id: `j${++n}`, moduleId, instanceId, jobId, intervalMs, enabled: true, consecutiveFailures: 0, lastStatus: null }; jobs.push(j); }
        return { ...j };
      },
      findById: async (id) => { const j = jobs.find((x) => x._id === id); return j ? { ...j } : null; },
      list: async (f = {}) => jobs.filter(pick(f)).map((j) => ({ ...j })),
      update: async (id, set) => { const j = jobs.find((x) => x._id === id); Object.assign(j, set); return { ...j }; },
      deleteForInstance: async (iid) => { for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].instanceId === iid) jobs.splice(i, 1); },
      deleteExcept: async (iid, ids) => { for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].instanceId === iid && !ids.includes(jobs[i].jobId)) jobs.splice(i, 1); },
      _all: jobs,
    },
    events: {
      insert: async (ev) => { events.push({ _id: `e${++n}`, ...ev, ack: false }); },
      list: async (f = {}) => events.filter(pick({ moduleId: f.moduleId, instanceId: f.instanceId })).reverse(),
      findById: async (id) => events.find((x) => x._id === id) ?? null,
      ack: async (id) => { const e = events.find((x) => x._id === id); if (e) e.ack = true; return e ?? null; },
      _all: events,
    },
  };
}

async function setup(schedulerOptions = {}, extraConfig = {}) {
  reset();
  const repos = memRepos();
  const pw = await hashPassword('correct-horse');
  await repos.users.create({ email: 'admin@x.io', passwordHash: pw, role: 'admin' });
  await repos.users.create({ email: 'viewer@x.io', passwordHash: pw, role: 'viewer' });
  const config = {
    ...loadConfig({ JWT_SECRET: 'x'.repeat(40), LOG_LEVEL: 'silent', MODULES_DIR: dir, METRICS_BATCH_MS: '0' }),
    schedulerOptions: { minIntervalMs: 10, maxJitterMs: 0, jobTimeoutMs: 60000, breakerBackoffMs: [40, 80], ...schedulerOptions },
    ...extraConfig,
  };
  const app = await buildServer({ withDb: false, repos, config, crypto: createCrypto({ masterKey: 'd'.repeat(64) }) });
  apps.push(app);
  const login = async (email) => (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct-horse' } })).json().accessToken;
  const adminToken = await login('admin@x.io');
  const viewerToken = await login('viewer@x.io');
  const H = (t) => ({ authorization: `Bearer ${t}` });
  const mkInstance = async (name, extra = {}) => (await app.inject({ method: 'POST', url: '/api/instances', headers: H(adminToken), payload: { moduleId: 'ticker', name, config: {}, ...extra } })).json();
  return { app, repos, admin: H(adminToken), viewer: H(viewerToken), adminToken, viewerToken, mkInstance };
}

async function waitFor(pred, ms = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pred()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('waitFor: délai dépassé');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Tests ----------
test('parseDuration', () => {
  assert.equal(parseDuration('30s'), 30000);
  assert.equal(parseDuration('5m'), 300000);
  assert.equal(parseDuration('250ms'), 250);
  assert.throws(() => parseDuration('vite'));
});

test('bus : un écouteur qui plante n\'affecte ni l\'émetteur ni les autres', async () => {
  const errors = [];
  const bus = createBus({ onError: (e) => errors.push(e.message) });
  const got = [];
  bus.onAny(() => { throw new Error('sync boom'); });
  bus.onAny(async () => { throw new Error('async boom'); });
  bus.onAny((e) => got.push(e.type));
  bus.emit({ type: 'a.b', instanceId: 42 });
  await sleep(5);
  assert.deepEqual(got, ['a.b']);
  assert.equal(errors.length, 2);
  assert.throws(() => bus.emit({ type: 'x', severity: 'nope' }));
  assert.equal(bus.emit({ type: 'y', severity: undefined, persist: undefined }).severity, 'info'); // régression : undefined n'écrase pas les défauts
});

test('jobs exécutés périodiquement pour chaque instance activée, état persisté', async () => {
  const { repos, mkInstance } = await setup();
  const a = await mkInstance('A');
  const b = await mkInstance('B');
  const off = await mkInstance('Off', { enabled: false });
  state().result = { status: 'degraded' };
  await waitFor(() => state().calls.filter((c) => c.id === a.id).length >= 3 && state().calls.some((c) => c.id === b.id));
  assert.ok(!state().calls.some((c) => c.id === off.id), 'instance désactivée ne doit pas tourner');
  await waitFor(() => repos.instances._all.find((i) => i._id === a.id).status === 'degraded');
  const job = repos.jobs._all.find((j) => j.instanceId === a.id);
  await waitFor(() => repos.jobs._all.find((j) => j.instanceId === a.id).lastStatus === 'ok');
  assert.equal(job.jobId, 'tick');
  assert.equal(repos.jobs._all.filter((j) => j.instanceId === off.id).length, 0);
});

test('pas de chevauchement : un job lent ne tourne jamais en double', async () => {
  const { mkInstance } = await setup();
  reset(); state().slow = 80;
  await mkInstance('Slow');
  await waitFor(() => state().calls.length >= 3, 4000);
  assert.equal(state().maxRunning, 1);
});

test('échecs : backoff, instance « down » après 3 échecs, événement unique puis récupération', async () => {
  const { repos, mkInstance } = await setup({ maxBackoffFactor: 4, failuresBeforeDown: 3 });
  reset(); state().fail = true;
  const inst = await mkInstance('Flaky');
  await waitFor(() => repos.instances._all.find((i) => i._id === inst.id).status === 'down', 5000);
  const calls = state().calls.map((c) => c.at);
  const gaps = calls.slice(1).map((t, i) => t - calls[i]);
  assert.ok(gaps.length >= 2 && gaps[gaps.length - 1] > gaps[0], `backoff attendu, écarts=${gaps}`);
  await waitFor(() => repos.events._all.some((e) => e.type === 'core.job.failed'));
  await sleep(300); // plusieurs échecs de plus : toujours un seul événement
  assert.equal(repos.events._all.filter((e) => e.type === 'core.job.failed').length, 1);
  assert.equal(repos.events._all.find((e) => e.type === 'core.job.failed').severity, 'warning');

  state().fail = false;
  await waitFor(() => repos.instances._all.find((i) => i._id === inst.id).status === 'ok', 5000);
  await waitFor(() => repos.events._all.some((e) => e.type === 'core.job.recovered'));
  assert.equal(repos.jobs._all[0].consecutiveFailures, 0);
});

test('timeout : job suspendu interrompu (AbortSignal) et compté comme échec', async () => {
  const { repos, mkInstance } = await setup({ jobTimeoutMs: 60 });
  reset(); state().hang = true;
  await mkInstance('Hang');
  await waitFor(() => repos.jobs._all[0]?.lastStatus === 'error');
  assert.match(repos.jobs._all[0].lastError, /timeout/);
  assert.equal(state().aborted, true);
});

test('régulation : 1 job à la fois par hôte, parallèle entre hôtes', async () => {
  const { mkInstance } = await setup({ maxConcurrentJobs: 6 });
  reset(); state().slow = 60;
  await mkInstance('A', { config: { host: '10.0.0.1' } });
  await mkInstance('B', { config: { host: '10.0.0.1' } });
  await waitFor(() => state().calls.length >= 4, 4000);
  assert.equal(state().maxRunning, 1, 'même hôte : jamais en parallèle');

  reset(); state().slow = 60;
  await mkInstance('C', { config: { host: '10.0.0.2' } });
  await mkInstance('D', { config: { host: '10.0.0.3' } });
  await waitFor(() => state().maxRunning >= 2, 4000);
});

test('régulation : concurrence globale bornée, attente en file hors timeout', async () => {
  const { repos, mkInstance } = await setup({ maxConcurrentJobs: 2, jobTimeoutMs: 150 });
  reset(); state().slow = 80;
  for (const n of ['a', 'b', 'c', 'd', 'e']) await mkInstance(n, { config: { host: `h-${n}` } });
  await waitFor(() => state().calls.length >= 8, 5000);
  assert.ok(state().maxRunning <= 2, `maxRunning=${state().maxRunning}`);
  assert.ok(repos.jobs._all.every((j) => j.lastStatus !== 'error'), 'l\'attente en file ne doit pas provoquer de timeout');
});

test('circuit breaker : paliers espacés après 3 échecs, reprise immédiate au succès', async () => {
  const { repos, mkInstance } = await setup({ breakerBackoffMs: [250, 500] });
  reset(); state().fail = true;
  const inst = await mkInstance('Breaker');
  await waitFor(() => state().calls.length >= 5, 6000);
  const t = state().calls.map((c) => c.at);
  assert.ok(t[3] - t[2] >= 240, `palier 1 attendu, écart=${t[3] - t[2]}`);
  assert.ok(t[4] - t[3] >= 490, `palier 2 attendu, écart=${t[4] - t[3]}`);
  assert.equal(repos.events._all.filter((e) => e.type === 'core.job.failed')[0].payload.circuit, 'open');
  state().fail = false;
  await waitFor(() => repos.instances._all.find((i) => i._id === inst.id).status === 'ok', 5000);
  assert.equal(repos.jobs._all[0].consecutiveFailures, 0);
});

test('GET /api/system/scheduler-stats : JWT requis, aucune donnée sensible, file et breakers', async () => {
  const { app, viewer, mkInstance } = await setup({ breakerBackoffMs: [5000] });
  reset(); state().fail = true;
  await mkInstance('Stats', { config: { host: '10.9.9.9' } });
  await waitFor(() => state().calls.length >= 3, 4000);
  assert.equal((await app.inject({ url: '/api/system/scheduler-stats' })).statusCode, 401);
  const r = await app.inject({ url: '/api/system/scheduler-stats', headers: viewer });
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.enabled, true);
  assert.ok(body.limiter.maxGlobal >= 1);
  assert.ok(body.breakers.length >= 1 && body.breakers[0].instance === 'Stats');
  assert.ok(body.pool && 'rest' in body.pool && 'ssh' in body.pool && 'snmp' in body.pool);
  assert.ok(!r.body.includes('10.9.9.9'), 'aucune IP dans les stats');
});

test('raison d\'une panne : le code renvoyé par le module est conservé, le texte libre ignoré, effacé au succès', async () => {
  const { repos, app, admin, mkInstance } = await setup({ failuresBeforeDown: 100, breakerBackoffMs: [40] });
  reset(); state().result = { status: 'down', error: 'TIMEOUT' };
  await mkInstance('Raison');
  await waitFor(() => repos.jobs._all[0]?.lastError === 'TIMEOUT');
  const run = () => app.inject({ method: 'POST', url: `/api/jobs/${repos.jobs._all[0]._id}/run`, headers: admin });
  state().result = { status: 'down', error: 'mot de passe: hunter2' };
  await waitFor(async () => (await run()).statusCode === 200);
  assert.equal(repos.jobs._all[0].lastError, null);
  state().result = { status: 'degraded', error: 'AUTH' };
  await waitFor(async () => (await run()).statusCode === 200);
  assert.equal(repos.jobs._all[0].lastError, 'AUTH');
  state().result = { status: 'ok', error: 'AUTH' };
  await waitFor(async () => (await run()).statusCode === 200);
  assert.equal(repos.jobs._all[0].lastError, null);
});

test('API jobs : PATCH (admin), bornes d\'intervalle, désactivation, run manuel', async () => {
  const { app, admin, viewer, mkInstance } = await setup();
  const inst = await mkInstance('J');
  await waitFor(() => state().calls.length >= 1);
  const [job] = (await app.inject({ url: `/api/jobs?instanceId=${inst.id}`, headers: viewer })).json();
  assert.equal(job.jobId, 'tick');

  const patch = (headers, payload) => app.inject({ method: 'PATCH', url: `/api/jobs/${job.id}`, headers, payload });
  assert.equal((await patch(viewer, { enabled: false })).statusCode, 403);
  assert.equal((await patch(admin, { intervalMs: 1 })).statusCode, 400); // < min
  assert.equal((await patch(admin, { intervalMs: 'x' })).statusCode, 400);
  assert.equal((await patch(admin, { enabled: false })).statusCode, 200);

  await sleep(60); // laisse finir une éventuelle exécution en cours
  const n = state().calls.length;
  await sleep(150);
  assert.equal(state().calls.length, n, 'job désactivé ne doit plus tourner');

  const run = await app.inject({ method: 'POST', url: `/api/jobs/${job.id}/run`, headers: admin });
  assert.equal(run.statusCode, 200);
  assert.equal(run.json().status, 'ok');
  assert.equal(state().calls.length, n + 1);
  assert.equal((await app.inject({ method: 'POST', url: `/api/jobs/${job.id}/run`, headers: viewer })).statusCode, 403);
  assert.equal((await patch(admin, { enabled: true })).statusCode, 200);
  await waitFor(() => state().calls.length > n + 1);
});

test('désactiver puis supprimer une instance arrête et nettoie ses jobs', async () => {
  const { app, repos, admin, mkInstance } = await setup();
  const inst = await mkInstance('D');
  await waitFor(() => state().calls.length >= 1);

  await app.inject({ method: 'PATCH', url: `/api/instances/${inst.id}`, headers: admin, payload: { enabled: false } });
  await sleep(60);
  const n = state().calls.length;
  await sleep(120);
  assert.equal(state().calls.length, n);

  await app.inject({ method: 'PATCH', url: `/api/instances/${inst.id}`, headers: admin, payload: { enabled: true } });
  await waitFor(() => state().calls.length > n);

  await app.inject({ method: 'DELETE', url: `/api/instances/${inst.id}`, headers: admin });
  assert.equal(repos.jobs._all.length, 0);
  await sleep(60);
  const m = state().calls.length;
  await sleep(120);
  assert.equal(state().calls.length, m);
});

test('journal : seuls warning+ et persist:true sont stockés ; ack réservé operator/admin', async () => {
  const { app, repos, admin, viewer } = await setup();
  const bus = app.modules.bus;
  bus.emit({ type: 'ticker.tick', moduleId: 'ticker', instanceId: 'x' }); // info → pas stocké
  bus.emit({ type: 'ticker.keep', moduleId: 'ticker', persist: true });
  bus.emit({ type: 'ticker.warn', moduleId: 'ticker', severity: 'error', payload: { why: 'x' } });
  await waitFor(() => repos.events._all.length === 2);
  assert.deepEqual(repos.events._all.map((e) => e.type), ['ticker.keep', 'ticker.warn']);

  assert.equal((await app.inject({ url: '/api/events', headers: viewer })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/events' })).statusCode, 401);
  const id = repos.events._all[1]._id;
  assert.equal((await app.inject({ method: 'POST', url: `/api/events/${id}/ack`, headers: viewer })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: `/api/events/${id}/ack`, headers: admin })).statusCode, 200);
  assert.equal(repos.events._all[1].ack, true);
});

test('un module ne peut émettre qu\'un événement déclaré', async () => {
  const { app } = await setup({}, {});
  const entry = app.modules.registry.get('ticker');
  assert.throws(() => entry.ctx.events.emit('ticker.inconnu'), /non déclaré/);
});

// ---------- Socket.io ----------
async function listen(app) {
  await app.listen({ host: '127.0.0.1', port: 0 });
  return `http://127.0.0.1:${app.server.address().port}`;
}
const client = (url, token) => connect(url, { auth: token ? { token } : {}, transports: ['websocket'], reconnection: false });
const once = (sock, ev) => new Promise((res) => sock.once(ev, res));
const emitAck = (sock, ev, msg) => new Promise((res) => sock.emit(ev, msg, res));

test('socket.io : handshake refusé sans JWT valide', async () => {
  const { app } = await setup();
  const url = await listen(app);
  const noToken = client(url);
  const bad = client(url, 'pas.un.jwt');
  for (const s of [noToken, bad]) {
    const err = await once(s, 'connect_error');
    assert.equal(err.message, 'unauthorized');
    s.close();
  }
});

test('socket.io : abonnement par instance, isolation, désabonnement', async () => {
  const { app, mkInstance, viewerToken, adminToken } = await setup();
  const url = await listen(app);
  const a = await mkInstance('A'); const b = await mkInstance('B');
  const viewer = client(url, viewerToken);
  const admin = client(url, adminToken);
  await Promise.all([once(viewer, 'connect'), once(admin, 'connect')]);

  assert.deepEqual(await emitAck(viewer, 'subscribe', { moduleId: 'ticker', instanceId: a.id }), { ok: true, room: `module:ticker:instance:${a.id}` });
  assert.equal((await emitAck(viewer, 'subscribe', { moduleId: 'inconnu' })).error, 'unknown_module');
  assert.equal((await emitAck(viewer, 'subscribe', { moduleId: 'ticker', instanceId: 'zzz' })).error, 'unknown_instance');
  assert.equal((await emitAck(viewer, 'subscribe', null)).ok, false);

  const seen = [];
  viewer.on('event', (e) => seen.push(e));
  const adminSeen = [];
  admin.on('event', (e) => adminSeen.push(e));
  await emitAck(admin, 'subscribe', { moduleId: 'ticker' }); // tout le module

  await waitFor(() => seen.some((e) => e.type === 'ticker.tick'));
  assert.ok(seen.every((e) => e.instanceId === a.id), 'le viewer ne reçoit que l\'instance A');
  await waitFor(() => adminSeen.some((e) => e.instanceId === a.id) && adminSeen.some((e) => e.instanceId === b.id));

  await emitAck(viewer, 'unsubscribe', { moduleId: 'ticker', instanceId: a.id });
  await sleep(80);
  const n = seen.length;
  await sleep(150);
  assert.equal(seen.length, n, 'plus d\'événements après unsubscribe');
  viewer.close(); admin.close();
});

test('socket.io : les alertes warning+ vont à tous (notifications), sans doublon', async () => {
  const { app, viewerToken } = await setup();
  const url = await listen(app);
  const viewer = client(url, viewerToken);
  await once(viewer, 'connect');
  await emitAck(viewer, 'subscribe', { moduleId: 'ticker' }); // salle module + notifications
  const got = [];
  viewer.on('event', (e) => got.push(e));
  app.modules.bus.emit({ type: 'ticker.alert', moduleId: 'ticker', severity: 'critical', payload: { x: 1 } });
  app.modules.bus.emit({ type: 'core.boot', severity: 'warning' }); // sans module : salle notifications seule
  await waitFor(() => got.length >= 2);
  await sleep(50);
  assert.deepEqual(got.map((e) => e.type).sort(), ['core.boot', 'ticker.alert']);
  assert.ok(!('persist' in got[0]));
  viewer.close();
});

test('socket.io : déconnexion à l\'expiration du JWT', async () => {
  const { app, repos } = await setup({}, {});
  // Jeton expirant dans 1 s, signé avec la clé du serveur
  const token = app.jwt.sign({ sub: repos.users ? (await repos.users.findByEmail('admin@x.io'))._id : '', role: 'admin', tv: 0 }, { expiresIn: '1s' });
  const url = await listen(app);
  const s = client(url, token);
  await once(s, 'connect');
  const expired = once(s, 'auth:expired');
  await Promise.race([expired, sleep(2500).then(() => { throw new Error('pas d\'expiration signalée'); })]);
  await waitFor(() => s.disconnected);
  s.close();
});

test('causalité : l\'origine se propage dans un contexte async et reste hors de l\'enveloppe énumérable', async () => {
  const { runWithOrigin, currentOrigin } = await import('./causality.js');
  const bus = createBus();
  const seen = [];
  bus.onAny((e) => seen.push(e));
  bus.emit({ type: 'a.b' });
  await runWithOrigin({ runId: 'r1', depth: 2 }, async () => { await new Promise((r) => setTimeout(r, 5)); bus.emit({ type: 'a.c' }); });
  assert.equal(currentOrigin(), null);
  assert.equal(seen[0].origin, undefined);
  assert.deepEqual({ ...seen[1].origin }, { runId: 'r1', depth: 2 });
  assert.ok(!Object.keys(seen[1]).includes('origin')); // jamais sérialisé (Socket.io, persistance)
});

test('socket.io : metrics.batch regroupe les info par module, instance isolée, warning+ immédiat', async () => {
  const { app, viewerToken, adminToken, mkInstance } = await setup({}, { metricsBatchMs: 100 });
  const url = await listen(app);
  const a = await mkInstance('A'); const b = await mkInstance('B');
  const viewer = client(url, viewerToken); const admin = client(url, adminToken);
  await Promise.all([once(viewer, 'connect'), once(admin, 'connect')]);
  await emitAck(viewer, 'subscribe', { moduleId: 'ticker', instanceId: a.id });
  await emitAck(admin, 'subscribe', { moduleId: 'ticker' });
  const vb = []; const ab = []; const imm = [];
  viewer.on('metrics.batch', (m) => vb.push(...m.items)); admin.on('metrics.batch', (m) => ab.push(...m.items));
  viewer.on('event', (e) => imm.push(e));
  const bus = app.modules.bus;
  for (let i = 0; i < 3; i++) bus.emit({ type: 'ticker.x', moduleId: 'ticker', instanceId: a.id, payload: { i } });
  bus.emit({ type: 'ticker.x', moduleId: 'ticker', instanceId: b.id, payload: {} });
  bus.emit({ type: 'ticker.alert', moduleId: 'ticker', instanceId: a.id, severity: 'critical', payload: {} });
  await waitFor(() => ab.filter((e) => e.type === 'ticker.x').length >= 4 && vb.filter((e) => e.type === 'ticker.x').length >= 3);
  await sleep(150);
  assert.equal(vb.filter((e) => e.type === 'ticker.x').length, 3, 'viewer : instance A seulement, sans doublon');
  assert.ok(vb.every((e) => e.instanceId === a.id));
  assert.equal(ab.filter((e) => e.type === 'ticker.x').length, 4);
  assert.ok(imm.some((e) => e.type === 'ticker.alert') && !imm.some((e) => e.type === 'ticker.x'));
  viewer.close(); admin.close();
});
