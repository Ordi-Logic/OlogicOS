#!/usr/bin/env node
// Banc d'essai du scheduler : N jobs factices (latence simulée) à travers le vrai planificateur, sans MongoDB.
//   node scripts/bench-scheduler.mjs [instances=250] [durée_s=30] [intervalle_s=10] [--no-stagger]
// Mesure : démarrages/s (pic), concurrence max par protocole, lag p99 de la boucle d'événements, cycles ignorés.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createScheduler } from '../core/backend/src/events/scheduler.js';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const N = Number(args[0] ?? 250), DURATION = Number(args[1] ?? 30), INTERVAL = Number(args[2] ?? 10);
const stagger = !process.argv.includes('--no-stagger');
const PROTOS = [['ssh'], ['snmp'], ['rest'], ['pg']];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const starts = new Map(); const cur = {}; const peak = {};
const handlerFor = (proto) => async () => {
  starts.set(Math.floor(Date.now() / 1000), (starts.get(Math.floor(Date.now() / 1000)) ?? 0) + 1);
  cur[proto] = (cur[proto] ?? 0) + 1; peak[proto] = Math.max(peak[proto] ?? 0, cur[proto]);
  await sleep(20 + Math.random() * 130);
  cur[proto]--;
  return { status: 'ok' };
};
const registry = new Map(PROTOS.map((c, i) => [`m${i}`, { status: 'loaded', manifest: { id: `m${i}`, connectors: c, jobs: [{ id: 'poll', handler: 'poll', defaultInterval: `${INTERVAL}s` }] }, handlers: { jobs: { poll: handlerFor(c[0]) } }, ctx: {} }]));
const instances = Array.from({ length: N }, (_, i) => ({ _id: `bench-${i}`, moduleId: `m${i % PROTOS.length}`, enabled: true, config: { host: `10.0.${Math.floor(i / 250)}.${i % 250}` } }));
const jobs = new Map();
const sched = createScheduler({
  registry, bus: { emit: () => {} }, log: { error: () => {} },
  instancesRepo: { list: async () => instances, findById: async (id) => instances.find((i) => i._id === id), setStatus: async () => {} },
  jobsRepo: {
    ensure: async ({ moduleId, instanceId, jobId, intervalMs }) => { if (!jobs.has(instanceId)) jobs.set(instanceId, { _id: instanceId, moduleId, instanceId, jobId, intervalMs, enabled: true, consecutiveFailures: 0 }); return { ...jobs.get(instanceId) }; },
    deleteExcept: async () => {}, update: async () => ({}), findById: async () => null, deleteForInstance: async () => {},
  },
  getInstance: async (id) => instances.find((i) => i._id === id),
  maxJitterMs: stagger ? INTERVAL * 1000 : 0, rearmJitterPct: stagger ? 0.05 : 0, maxConcurrentJobs: 12,
});

const lag = monitorEventLoopDelay({ resolution: 10 }); lag.enable();
console.log(`Bench scheduler : ${N} instances · intervalle ${INTERVAL}s · ${DURATION}s · étalement ${stagger ? 'ON' : 'OFF'}`);
await sched.start();
await sleep(DURATION * 1000);
const stats = sched.getStats();
sched.stop(); lag.disable();

const perSec = [...starts.values()];
const total = perSec.reduce((a, b) => a + b, 0);
console.log(`Collectes : ${total} (${(total / DURATION).toFixed(1)}/s en moyenne) · pic ${Math.max(0, ...perSec)}/s sur ${starts.size} secondes actives`);
console.log(`Concurrence max observée :`, peak, '· plafonds :', Object.fromEntries(Object.entries(stats.limiter.protocols).map(([k, v]) => [k, v.max])), `· global ${stats.limiter.maxGlobal}`);
console.log(`Event loop lag : p50 ${(lag.percentile(50) / 1e6).toFixed(1)} ms · p99 ${(lag.percentile(99) / 1e6).toFixed(1)} ms · max ${(lag.max / 1e6).toFixed(1)} ms`);
console.log(`Cycles ignorés : ${stats.skippedCycles} · en file en fin de test : ${stats.queue.length}`);
process.exit(0);
