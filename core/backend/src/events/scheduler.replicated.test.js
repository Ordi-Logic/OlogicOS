// Ordonnanceur : instance répliquée = job exécuté sur chaque nœud en ligne, résultat agrégé, état par nœud.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler } from './scheduler.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function harness({ online, remoteResult = async () => ({ status: 'ok' }), local = async () => ({ status: 'ok' }), placement }) {
  const instance = { _id: 'i1', moduleId: 'm', enabled: true, config: { host: 'h' }, satelliteId: 'A', placement };
  const seen = []; const states = []; const jobs = []; const statuses = [];
  const registry = new Map([['m', { status: 'loaded', ctx: {}, manifest: { id: 'm', connectors: [], jobs: [{ id: 'poll', handler: 'poll', defaultInterval: '5ms' }] }, handlers: { jobs: { poll: async (inst) => { seen.push(['master', inst.satelliteId]); return local(inst); } } } }]]);
  const hub = { isOnline: (id) => online.has(id), runJob: async (id, { instance: i }) => { seen.push([id, i.satelliteId]); return remoteResult(id, i); } };
  const sched = createScheduler({
    registry, bus: { emit: () => {} }, log: { error: () => {} }, getRemote: () => hub,
    instancesRepo: { list: async () => [instance], findById: async () => instance, setStatus: async (id, s) => { statuses.push(s); }, update: async (id, { set }) => { states.push(set.placementState); } },
    jobsRepo: {
      ensure: async ({ moduleId, instanceId, jobId, intervalMs }) => { if (!jobs[0]) jobs.push({ _id: 'j1', moduleId, instanceId, jobId, intervalMs, enabled: true, consecutiveFailures: 0 }); return jobs[0]; },
      deleteExcept: async () => {}, update: async (_id, set) => Object.assign(jobs[0], set), findById: async () => ({ ...jobs[0] }), deleteForInstance: async () => {},
    },
    getInstance: async () => instance, minIntervalMs: 1, maxJitterMs: 0, jobTimeoutMs: 2000, failuresBeforeDown: 3,
  });
  return { sched, seen, states, statuses };
}

test('réplication : chaque nœud en ligne exécute le job avec SON identifiant de nœud ; maître inclus', async () => {
  const h = harness({ online: new Set(['A', 'B']), placement: { mode: 'replicated', nodes: [null, 'A', 'B'] } });
  await h.sched.start();
  while (h.statuses.length < 1) await sleep(5);
  h.sched.stop();
  const first = h.seen.slice(0, 3).map(([n, sat]) => `${n}:${sat}`).sort();
  assert.deepEqual(first, ['A:A', 'B:B', 'master:null']);
  assert.equal(h.statuses[0], 'ok');
  assert.deepEqual(Object.keys(h.states[0]).sort(), ['A', 'B', 'master']);
});

test('réplication : un nœud hors ligne ou en échec = instance dégradée, jamais down tant qu\'un nœud répond', async () => {
  const h = harness({ online: new Set(['A']), placement: { mode: 'replicated', nodes: ['A', 'B'] } });
  await h.sched.start();
  while (h.statuses.length < 1) await sleep(5);
  h.sched.stop();
  assert.equal(h.statuses[0], 'degraded');
  assert.equal(h.states[0].B.online, false); assert.equal(h.states[0].A.status, 'ok');
  assert.ok(!h.seen.some(([n]) => n === 'B'), 'aucun job envoyé au nœud hors ligne');
});

test('réplication : tous les nœuds en échec = down ; aucun nœud en ligne = pause sans échec compté', async () => {
  const bad = harness({ online: new Set(['A', 'B']), remoteResult: async () => { throw new Error('boom'); }, placement: { mode: 'replicated', nodes: ['A', 'B'] } });
  await bad.sched.start();
  while (!bad.statuses.length && !bad.states.length) await sleep(5);
  await sleep(30); bad.sched.stop();
  assert.ok(bad.states[0].A.status === 'down' && bad.states[0].B.status === 'down');
  const none = harness({ online: new Set(), placement: { mode: 'replicated', nodes: ['A', 'B'] } });
  await none.sched.start(); await sleep(60); none.sched.stop();
  assert.equal(none.seen.length, 0);
  assert.deepEqual(none.statuses.filter((s) => s !== 'unknown'), []);
});
