import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from './notify.js';

test('notification globale en échec : nouvel essai après 30 s ; réussie : une par 5 minutes', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const handlers = [];
  let ok = false; let tries = 0;
  createNotifier({
    settings: { get: () => ({ general: { instanceName: 'Lab' }, notifications: { enabled: true, minSeverity: 'warning' } }) },
    integrations: { facadeFor: () => ({ notify: async () => { tries++; return ok ? { ok: true } : { ok: false, code: 'TIMEOUT' }; } }) },
    bus: { onAny: (fn) => { handlers.push(fn); return () => {}; } },
  });
  const emit = () => handlers[0]({ type: 'core.job.down', severity: 'warning' });
  await emit(); await emit();
  assert.equal(tries, 1);
  ok = true; ctx.mock.timers.tick(31_000);
  await emit();
  assert.equal(tries, 2);
  ctx.mock.timers.tick(31_000);
  await emit();
  assert.equal(tries, 2);
});
