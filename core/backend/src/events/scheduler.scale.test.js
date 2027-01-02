import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler, staggerOffset, hash32 } from './scheduler.js';
import { createLimiter, protocolOf } from './limiter.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('étalement : déterministe, borné, réparti (250 instances sur 30 s)', () => {
  const ids = Array.from({ length: 250 }, (_, i) => `64f0c0a1b2c3d4e5f60718${String(i).padStart(2, '0')}:poll`);
  const a = ids.map((id) => staggerOffset(id, 30_000));
  assert.deepEqual(a, ids.map((id) => staggerOffset(id, 30_000)), 'stable d\'un appel à l\'autre');
  assert.ok(a.every((o) => o >= 0 && o < 30_000));
  const perSecond = new Map();
  for (const o of a) perSecond.set(Math.floor(o / 1000), (perSecond.get(Math.floor(o / 1000)) ?? 0) + 1);
  const worst = Math.max(...perSecond.values());
  assert.ok(worst <= 20, `pic de ${worst} démarrages/s (moyenne 8,3) : pas de thundering herd`);
  assert.ok(perSecond.size >= 25, 'toutes les secondes de la fenêtre sont utilisées');
  assert.ok(ids.map((id) => staggerOffset(id, 30_000, 5_000)).every((o) => o < 5_000), 'plafond respecté');
  assert.equal(staggerOffset('x', 30_000, 0), 0);
  assert.notEqual(hash32('a'), hash32('b'));
});

test('protocoles : déduits des connecteurs du manifeste, le plus contraint gagne', () => {
  assert.equal(protocolOf(['rest']), 'http');
  assert.equal(protocolOf(['rest', 'ssh']), 'ssh');
  assert.equal(protocolOf(['pg']), 'db');
  assert.equal(protocolOf(['snmp', 'rest']), 'snmp');
  assert.equal(protocolOf(['ipmi', 'net']), null);
  assert.equal(protocolOf(undefined), null);
});

test('limiteur : jamais plus de 4 SSH en parallèle, http indépendant, global respecté', async () => {
  const limiter = createLimiter({ maxGlobal: 12, protocolLimits: { ssh: 4, http: 8 } });
  const cur = { ssh: 0, http: 0, all: 0 }; const peak = { ssh: 0, http: 0, all: 0 };
  const job = (p, i) => limiter.run(`h-${p}-${i}`, async () => {
    cur[p]++; cur.all++; peak[p] = Math.max(peak[p], cur[p]); peak.all = Math.max(peak.all, cur.all);
    await sleep(15); cur[p]--; cur.all--;
  }, { protocol: p });
  await Promise.all([...Array.from({ length: 30 }, (_, i) => job('ssh', i)), ...Array.from({ length: 30 }, (_, i) => job('http', i))]);
  assert.equal(peak.ssh, 4); assert.equal(peak.http, 8); assert.ok(peak.all <= 12);
  assert.equal(limiter.stats().protocols.ssh.running, 0);
});

test('limiteur : setProtocolLimits à chaud libère les attentes ; slots rendus sur exception', async () => {
  const limiter = createLimiter({ maxGlobal: 12, protocolLimits: { ssh: 1 } });
  let release; const gate = new Promise((r) => { release = r; });
  const ran = [];
  const jobs = [1, 2, 3].map((n) => limiter.run(null, async () => { ran.push(n); await gate; }, { protocol: 'ssh' }));
  await sleep(10); assert.deepEqual(ran, [1]);
  limiter.setProtocolLimits({ ssh: 3 }); await sleep(10); assert.deepEqual(ran, [1, 2, 3]);
  release(); await Promise.all(jobs);
  await assert.rejects(limiter.run(null, async () => { throw new Error('boom'); }, { protocol: 'ssh' }));
  assert.equal(limiter.stats().protocols.ssh.running, 0);
});

// --- Scheduler avec dépôts factices ---
function harness({ handler, backoff = [40, 80, 200], intervalMs = 5, connectors = ['ssh'], extra = {} }) {
  const instance = { _id: 'i1', moduleId: 'm', enabled: true, config: { host: 'h1' } };
  const jobs = [];
  const registry = new Map([['m', { status: 'loaded', manifest: { id: 'm', connectors, jobs: [{ id: 'poll', handler: 'poll', defaultInterval: `${intervalMs}ms` }] }, handlers: { jobs: { poll: handler } }, ctx: {} }]]);
  const sched = createScheduler({
    registry, bus: { emit: () => {} }, log: { error: () => {} },
    instancesRepo: { list: async () => [instance], findById: async () => instance, setStatus: async () => {} },
    jobsRepo: {
      ensure: async ({ moduleId, instanceId, jobId, intervalMs: im }) => { let j = jobs[0]; if (!j) { j = { _id: 'j1', moduleId, instanceId, jobId, intervalMs: im, enabled: true, consecutiveFailures: 0 }; jobs.push(j); } return { ...j }; },
      deleteExcept: async () => {}, update: async (_id, set) => Object.assign(jobs[0], set), findById: async () => ({ ...jobs[0] }), deleteForInstance: async () => {},
    },
    getInstance: async () => instance,
    minIntervalMs: 1, maxJitterMs: 0, jobTimeoutMs: 5000, failuresBeforeDown: 3, breakerBackoffMs: backoff, ...extra,
  });
  return sched;
}

test('circuit breaker : paliers 40 → 80 → 200 ms après 3 échecs, état open exposé', async () => {
  const calls = [];
  const sched = harness({ handler: async () => { calls.push(Date.now()); throw new Error('timeout'); } });
  await sched.start();
  while (calls.length < 6) await sleep(5);
  const stats = sched.getStats();
  sched.stop();
  const gaps = calls.slice(1).map((t, i) => t - calls[i]);
  // Échecs 1-2 : backoff exponentiel court ; à partir du 3e : circuit ouvert, palier 40, puis 80, puis 200.
  assert.ok(gaps[2] >= 38, `1er palier ≥ 40 ms (${gaps[2]})`);
  assert.ok(gaps[3] >= 78, `2e palier ≥ 80 ms (${gaps[3]})`);
  assert.ok(gaps[4] >= 195, `3e palier ≥ 200 ms (${gaps[4]})`);
  const j = stats.jobs[0];
  assert.equal(j.circuit, 'open'); assert.ok(stats.breakers.length === 1);
});

test('circuit breaker : un succès referme le circuit', async () => {
  let fail = true; const calls = [];
  const sched = harness({ handler: async () => { calls.push(1); if (fail) throw new Error('x'); return { status: 'ok' }; }, backoff: [30] });
  await sched.start();
  while (calls.length < 3) await sleep(5);
  assert.equal(sched.getStats().jobs[0].circuit, 'open');
  fail = false;
  const n = calls.length; while (calls.length === n) await sleep(5);
  await sleep(20);
  assert.equal(sched.getStats().jobs[0].circuit, 'closed');
  sched.stop();
});

test('protocole : le plafond SSH du scheduler borne les collectes simultanées', async () => {
  let running = 0, peak = 0;
  const instances = Array.from({ length: 10 }, (_, i) => ({ _id: `i${i}`, moduleId: 'm', enabled: true, config: { host: `h${i}` } }));
  const registry = new Map([['m', { status: 'loaded', manifest: { id: 'm', connectors: ['ssh'], jobs: [{ id: 'poll', handler: 'poll', defaultInterval: '1h' }] }, handlers: { jobs: { poll: async () => { running++; peak = Math.max(peak, running); await sleep(30); running--; return { status: 'ok' }; } } }, ctx: {} }]]);
  const jobs = new Map();
  const sched = createScheduler({
    registry, bus: { emit: () => {} }, log: { error: () => {} },
    instancesRepo: { list: async () => instances, findById: async (id) => instances.find((i) => i._id === id), setStatus: async () => {} },
    jobsRepo: {
      ensure: async ({ moduleId, instanceId, jobId, intervalMs }) => { const k = instanceId; if (!jobs.has(k)) jobs.set(k, { _id: `j-${k}`, moduleId, instanceId, jobId, intervalMs, enabled: true, consecutiveFailures: 0 }); return { ...jobs.get(k) }; },
      deleteExcept: async () => {}, update: async () => ({}), findById: async () => null, deleteForInstance: async () => {},
    },
    getInstance: async (id) => instances.find((i) => i._id === id),
    maxJitterMs: 0, maxConcurrentJobs: 12, protocolLimits: { ssh: 3 },
  });
  await sched.start();
  await Promise.all(instances.map((i) => sched.runNow('m', 'poll', i._id)));
  sched.stop();
  assert.equal(peak, 3);
});

test('single-flight : un déclenchement concurrent est refusé et compté (skippedCycles)', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const sched = harness({ handler: async () => { await gate; return { status: 'ok' }; }, intervalMs: 3_600_000, extra: { maxJitterMs: 0 } });
  await sched.start();
  const first = sched.runNow('m', 'poll', 'i1');
  await sleep(10);
  await assert.rejects(sched.runNow('m', 'poll', 'i1'), { statusCode: 409 });
  assert.equal(sched.getStats().skippedCycles, 1);
  assert.equal(sched.getStats().jobs[0].skippedCycles, 1);
  release(); await first; sched.stop();
});

test('étalement : le premier armement suit le hash (nextRunAt différent selon l\'instance)', async () => {
  const mk = async (id) => {
    const instance = { _id: id, moduleId: 'm', enabled: true, config: { host: 'h' } };
    const registry = new Map([['m', { status: 'loaded', manifest: { id: 'm', jobs: [{ id: 'poll', handler: 'poll', defaultInterval: '30s' }] }, handlers: { jobs: { poll: async () => ({}) } }, ctx: {} }]]);
    const s = createScheduler({
      registry, bus: { emit: () => {} }, log: { error: () => {} },
      instancesRepo: { list: async () => [instance], findById: async () => instance, setStatus: async () => {} },
      jobsRepo: { ensure: async (d) => ({ _id: 'j', ...d, enabled: true, consecutiveFailures: 0 }), deleteExcept: async () => {}, update: async () => ({}), deleteForInstance: async () => {} },
      getInstance: async () => instance, maxJitterMs: 60_000,
    });
    await s.start(); const at = s.nextRun(id, 'poll') - Date.now(); s.stop(); return at;
  };
  const d1 = await mk('inst-A'); const d2 = await mk('inst-B');
  assert.ok(Math.abs(d1 - staggerOffset('inst-A:poll', 30_000)) < 50);
  assert.ok(Math.abs(d2 - staggerOffset('inst-B:poll', 30_000)) < 50);
  assert.notEqual(staggerOffset('inst-A:poll', 30_000), staggerOffset('inst-B:poll', 30_000));
});

test('timeout : tant que le handler expiré tourne encore, aucune seconde exécution en parallèle', async () => {
  let running = 0; let max = 0; let calls = 0; const releases = [];
  const sched = harness({
    handler: () => { calls++; max = Math.max(max, ++running); return new Promise((r) => releases.push(() => { running--; r({ status: 'ok' }); })); },
    extra: { jobTimeoutMs: 20, lingerFactor: 1000, breakerEnabled: false, maxBackoffFactor: 1 },
  });
  await sched.start();
  while (!releases.length) await sleep(5);
  await sleep(100); // timeout passé, plusieurs échéances ignorées
  assert.equal(calls, 1);
  releases.shift()();
  while (calls < 2) await sleep(5);
  sched.stop();
  assert.equal(max, 1);
});

test('timeout : un handler qui ne rend jamais la main ne bloque pas le job au-delà du plafond', async () => {
  let calls = 0;
  const sched = harness({ handler: () => { calls++; return new Promise(() => {}); }, extra: { jobTimeoutMs: 20, lingerFactor: 2, breakerEnabled: false, maxBackoffFactor: 1 } });
  await sched.start();
  while (calls < 2) await sleep(5);
  sched.stop();
});
