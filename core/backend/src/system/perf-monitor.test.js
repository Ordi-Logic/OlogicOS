import test from 'node:test';
import assert from 'node:assert/strict';
import { createPerfMonitor, createPerformanceProvider } from './perf-monitor.js';

test('moniteur : lag, mémoire, CPU ; historique borné', async () => {
  const m = createPerfMonitor({ intervalMs: 20, historySize: 3 });
  m.start();
  await new Promise((r) => setTimeout(r, 120));
  const snap = m.snapshot(); m.stop();
  assert.ok(snap.history.length > 0 && snap.history.length <= 3);
  const c = snap.current;
  assert.ok(c.rssMB > 0 && c.heapUsedMB > 0 && c.lagMs.p99 >= 0 && c.cpuPct >= 0);
});

test('fournisseur : workers/file/breakers/protocoles sans donnée sensible', async () => {
  const stats = { jobs: [{}, {}], queue: [{ state: 'queued' }, { state: 'running' }], skippedCycles: 4, breakers: [{ instanceId: 'x', lastError: 'secret' }],
    limiter: { running: 4, maxGlobal: 12, waitingGlobal: 2, waitingHosts: 1, protocols: { ssh: { max: 4, running: 4, waiting: 2 } } },
    modules: [{ moduleId: 'm', jobs: 2, avgDurationMs: 30, queued: 1, running: 1, runs: 9 }] };
  const m = createPerfMonitor();
  const out = await createPerformanceProvider({ monitor: m, scheduler: { getStats: () => stats }, connectors: null, getInstanceCount: async () => 2 })();
  assert.deepEqual(out.scheduler.workers, { running: 4, max: 12 });
  assert.equal(out.scheduler.queue.waiting, 3); assert.equal(out.scheduler.breakers.open, 1);
  assert.ok(!JSON.stringify(out).includes('secret'));
  assert.equal(out.scheduler.instances, 2);
});
