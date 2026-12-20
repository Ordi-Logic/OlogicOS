import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUserAlerts } from './user-alerts.js';

function setup(userDocs, instanceDocs = []) {
  const handlers = [];
  const bus = { onAny: (fn) => { handlers.push(fn); return () => {}; } };
  const sent = [];
  const integrations = { facadeFor: () => ({ email: { send: async (m) => { sent.push(m); return { ok: true }; } } }) };
  let t = 1_000_000;
  const alerts = createUserAlerts({
    users: { list: async () => userDocs }, instances: { findById: async (id) => instanceDocs.find((i) => String(i._id) === String(id)) ?? null },
    integrations, settings: { get: () => ({ general: { instanceName: 'Lab' } }) }, bus, now: () => t,
  });
  return { alerts, sent, emit: (ev) => handlers[0](ev), tick: (ms) => { t += ms; } };
}
const u = (id, extra = {}) => ({ _id: id, email: `${id}@x.io`, role: 'operator', allowedModules: '*', locale: 'fr', notifications: { email: true, minSeverity: 'warning' }, ...extra });

test('courriel personnel : seulement les abonnés, seuil de sévérité respecté', async () => {
  const { sent, emit } = setup([u('a'), u('b', { notifications: { email: false, minSeverity: 'warning' } }), u('c', { notifications: { email: true, minSeverity: 'critical' } })]);
  await emit({ type: 'core.job.down', severity: 'warning' });
  assert.deepEqual(sent.map((m) => m.to), ['a@x.io']);
  await emit({ type: 'core.other', severity: 'critical' });
  assert.deepEqual(sent.map((m) => m.to).sort(), ['a@x.io', 'a@x.io', 'c@x.io']);
  await emit({ type: 'x.info', severity: 'info' });
  assert.equal(sent.length, 3, 'jamais de courriel pour une information');
});

test('droits respectés : allowedModules, instance privée, aucune donnée du payload', async () => {
  const priv = { _id: 'i1', moduleId: 'm1', visibility: 'private', ownerId: 'a' };
  const { sent, emit } = setup([u('a'), u('b'), u('r', { allowedModules: ['other'] })], [priv]);
  await emit({ type: 'm1.down', severity: 'error', moduleId: 'm1', instanceId: 'i1', payload: { password: 'S3CRET' } });
  assert.deepEqual(sent.map((m) => m.to), ['a@x.io'], 'instance privée : propriétaire seulement (b non propriétaire, r hors module)');
  assert.ok(!JSON.stringify(sent).includes('S3CRET'));
  await emit({ type: 'm2.down', severity: 'error', moduleId: 'm2' });
  assert.deepEqual(sent.slice(1).map((m) => m.to).sort(), ['a@x.io', 'b@x.io'], 'r est restreint à « other »');
});

test('anti-tempête et boucle évitée', async () => {
  const { sent, emit, tick } = setup([u('a')]);
  await emit({ type: 'core.job.down', severity: 'warning' });
  await emit({ type: 'core.job.down', severity: 'warning' });
  assert.equal(sent.length, 1);
  tick(6 * 60_000);
  await emit({ type: 'core.job.down', severity: 'warning' });
  assert.equal(sent.length, 2);
  await emit({ type: 'core.integration.failed', severity: 'warning' });
  assert.equal(sent.length, 2, 'l’échec d’envoi ne déclenche pas d’alerte');
});
