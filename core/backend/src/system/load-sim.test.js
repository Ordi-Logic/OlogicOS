import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoadSimulator } from './load-sim.js';
import { createLimiter } from '../events/limiter.js';

const setup = (extra = {}) => {
  const limiter = createLimiter({ maxGlobal: 12 });
  const events = [];
  const sim = createLoadSimulator({
    scheduler: { runVirtual: (h, p, fn) => limiter.run(h, fn, { protocol: p }) },
    bus: { emit: (e) => events.push(e) }, latency: () => 1,
    limits: { minInstances: 10, maxInstances: 500, minDurationSec: 1, maxDurationSec: 120, minIntervalSec: 1, maxIntervalSec: 120 }, ...extra,
  });
  return { sim, events, limiter };
};

test('simulateur : bornes validées, un seul run, résultat avec verdict', async () => {
  const { sim, events } = setup();
  await assert.rejects(sim.start({ instances: 5 }), { statusCode: 400 });
  await assert.rejects(sim.start({ instances: 50, durationSec: 9999 }), { statusCode: 400 });
  const started = await sim.start({ instances: 40, durationSec: 2, intervalSec: 1 });
  assert.ok(started.runId);
  await assert.rejects(sim.start({ instances: 40, durationSec: 2, intervalSec: 1 }), { statusCode: 409 });
  assert.equal(sim.status().state, 'running');
  await new Promise((r) => setTimeout(r, 2300));
  const st = sim.status();
  assert.equal(st.state, 'idle');
  const res = st.result;
  assert.equal(res.reason, 'completed'); assert.equal(res.instances, 40);
  assert.ok(res.ticks > 0 && res.failures > 0, 'les cibles « down » échouent');
  assert.ok(['ok', 'degraded'].includes(res.verdict));
  assert.ok(events.length > 0 && events.every((e) => e.moduleId === 'system' && e.severity === 'info' && e.payload.sim === true));
});

test('simulateur : arrêt anticipé nettoie tout et reste rejouable', async () => {
  const { sim } = setup();
  await sim.start({ instances: 20, durationSec: 30, intervalSec: 1 });
  const res = await sim.stop();
  assert.equal(res.reason, 'stopped');
  assert.equal(sim.status().state, 'idle');
  await sim.start({ instances: 10, durationSec: 5, intervalSec: 1 }); await sim.stop();
});
