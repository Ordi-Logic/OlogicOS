import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectivePolicy, validateOne, validateAll, intervalSecOf } from './policy.js';
import { createAlertPolicies } from './service.js';

const def = { eventKey: 'm.disk-high', label: { fr: 'a', en: 'a' }, description: { fr: 'a', en: 'a' }, defaultSeverity: 'warning', defaultConsecutiveCount: 2, defaultThreshold: { value: 90, unit: '%', min: 50, max: 99 } };
const manifest = { id: 'm', alertDefinitions: [def, { eventKey: 'm.down', label: { fr: 'b', en: 'b' }, description: { fr: 'b', en: 'b' } }] };

test('effectivePolicy : défauts du manifeste ⊕ surcharges', () => {
  assert.deepEqual(effectivePolicy(def, {}), { eventKey: 'm.disk-high', enabled: true, consecutiveCount: 2, cooldownMinutes: 0, severityOverride: null, severity: 'warning', threshold: 90 });
  const e = effectivePolicy(def, { enabled: false, consecutiveCount: 5, severityOverride: 'critical', thresholdOverride: 92 });
  assert.deepEqual([e.enabled, e.consecutiveCount, e.severity, e.threshold], [false, 5, 'critical', 92]);
  assert.equal(effectivePolicy({ eventKey: 'm.down', defaultEnabled: false }, {}).enabled, false);
  assert.equal(effectivePolicy({ eventKey: 'm.down' }, { thresholdOverride: 3 }).threshold, null); // pas de seuil déclaré
});

test('validateOne : bornes strictes, null = défaut, champs inconnus refusés', () => {
  assert.deepEqual(validateOne(def, { consecutiveCount: 3, thresholdOverride: 92, enabled: null }).policy, { consecutiveCount: 3, thresholdOverride: 92 });
  for (const bad of [{ consecutiveCount: 0 }, { consecutiveCount: 21 }, { consecutiveCount: 1.5 }, { cooldownMinutes: -1 }, { cooldownMinutes: 1441 }, { severityOverride: 'fatal' }, { thresholdOverride: 10 }, { thresholdOverride: 'x' }, { enabled: 'yes' }, { nope: 1 }]) {
    assert.ok(validateOne(def, bad).errors.length, JSON.stringify(bad));
  }
  assert.ok(validateOne({ eventKey: 'm.down' }, { thresholdOverride: 3 }).errors.length); // alerte sans seuil
});

test('validateAll : eventKey inconnu refusé, entrées vides retirées', () => {
  const r = validateAll(manifest, { 'm.down': { enabled: false }, 'm.disk-high': {}, 'm.disk-high ': null });
  assert.equal(r.errors.length, 1);
  assert.deepEqual(validateAll(manifest, { 'm.down': { enabled: false }, 'm.disk-high': null }).alertPolicies, { 'm.down': { enabled: false } });
  assert.ok(validateAll(manifest, []).errors.length);
});

test('intervalSecOf : pollingIntervalSec > intervalle du job > 60 s', () => {
  assert.equal(intervalSecOf({ config: { pollingIntervalSec: 30 } }, 5000), 30);
  assert.equal(intervalSecOf({ config: {} }, 15_000), 15);
  assert.equal(intervalSecOf({ config: {} }, null), 60);
});

test('service : replace / patchOne / resolve / threshold, appartenance au module', async () => {
  const docs = new Map([['a'.repeat(24), { _id: 'a'.repeat(24), moduleId: 'm', config: { pollingIntervalSec: 30 }, alertPolicies: {} }]]);
  const instances = { findById: async (id) => docs.get(String(id)) ?? null, update: async (id, { set }) => { Object.assign(docs.get(String(id)), set); } };
  const registry = new Map([['m', { manifest }]]);
  const svc = createAlertPolicies({ instances, registry });
  const id = 'a'.repeat(24);
  await assert.rejects(svc.replace(id, { 'm.zzz': { enabled: false } }), { statusCode: 400 });
  await svc.patchOne(id, 'm.disk-high', { consecutiveCount: 3, thresholdOverride: 95 });
  await svc.patchOne(id, 'm.disk-high', { enabled: false }); // fusion, pas remplacement
  assert.deepEqual(docs.get(id).alertPolicies['m.disk-high'], { consecutiveCount: 3, thresholdOverride: 95, enabled: false });
  const r = await svc.resolve('m', id, 'm.disk-high');
  assert.deepEqual([r.enabled, r.consecutiveCount, r.intervalSec, r.threshold], [false, 3, 30, 95]);
  assert.equal(await svc.threshold('m', id, 'm.disk-high'), 95);
  assert.equal(await svc.threshold('m', id, 'm.down'), null);
  assert.equal(await svc.resolve('other', id, 'm.disk-high'), null); // un module ne lit pas l'instance d'un autre
  await assert.rejects(svc.patchOne(id, 'm.disk-high', {}, { moduleId: 'other' }), { statusCode: 404 });
  assert.equal((await svc.replace(id, {})).effective[0].consecutiveCount, 2);
});

test('MCP : core_configure_instance_alerts (destructif, validé, audité) et core_list_instance_alerts', async () => {
  const { createToolRuntime } = await import('../mcp/runtime.js');
  const id = 'b'.repeat(24);
  const docs = new Map([[id, { _id: id, moduleId: 'm', config: { pollingIntervalSec: 30 }, alertPolicies: {} }]]);
  const instances = { findById: async (i) => docs.get(String(i)) ?? null, update: async (i, { set }) => { Object.assign(docs.get(String(i)), set); } };
  const alerts = createAlertPolicies({ instances, registry: new Map([['m', { manifest }]]) });
  const events = [];
  const service = {
    get: async (i) => { const d = docs.get(String(i)); if (!d) throw new Error('nf'); return { id: String(d._id), moduleId: d.moduleId }; },
    list: async () => [{ id, moduleId: 'm', name: 'Serveur M' }],
  };
  const rt = createToolRuntime({ registry: new Map(), service, repos: {}, bus: { emit: (e) => events.push(e) }, config: { mcpToolTimeoutMs: 5000 }, log: { error() {} }, getAlerts: () => alerts });
  const full = { type: 'api-key', name: 'k', modules: ['*'], readOnly: false };
  const ro = { ...full, readOnly: true };
  const tools = rt.describeTools(full).filter((t) => t.name.includes('instance_alerts'));
  assert.deepEqual(tools.map((t) => [t.name, t.readOnly, t.destructive]), [['core_list_instance_alerts', true, false], ['core_configure_instance_alerts', false, true]]);

  const ok = await rt.callTool(full, 'core_configure_instance_alerts', { instanceId: id, eventKey: 'm.disk-high', consecutiveCount: 3, thresholdOverride: 92 });
  assert.equal(ok.isError, false);
  assert.equal(ok.value.effective.consecutiveCount, 3);
  assert.equal(docs.get(id).alertPolicies['m.disk-high'].thresholdOverride, 92);
  assert.ok(events.some((e) => e.type === 'core.mcp.audit' && e.payload.tool === 'core_configure_instance_alerts' && e.payload.destructive === true));

  assert.equal((await rt.callTool(full, 'core_configure_instance_alerts', { instanceId: id, eventKey: 'm.disk-high', consecutiveCount: 99 })).isError, true); // schéma + bornes
  assert.equal((await rt.callTool(full, 'core_configure_instance_alerts', { instanceId: id, eventKey: 'm.nope', enabled: false })).isError, true);
  assert.equal((await rt.callTool(full, 'core_configure_instance_alerts', { instanceId: id, moduleId: 'other', eventKey: 'm.down', enabled: false })).isError, true);
  assert.equal((await rt.callTool(ro, 'core_configure_instance_alerts', { instanceId: id, eventKey: 'm.down', enabled: false })).isError, true); // clé lecture seule
  assert.equal(docs.get(id).alertPolicies['m.down'], undefined);

  const byName = await rt.callTool(full, 'core_configure_instance_alerts', { instanceId: 'serveur m', eventKey: 'm.disk-high', consecutiveCount: 4 });
  assert.equal(byName.isError, false);
  assert.equal(docs.get(id).alertPolicies['m.disk-high'].consecutiveCount, 4);

  const list = await rt.callTool(ro, 'core_list_instance_alerts', { instanceId: id });
  assert.equal(list.isError, false);
  assert.deepEqual(list.value.alerts.map((a) => a.eventKey), ['m.disk-high', 'm.down']);
  assert.equal(list.value.pollingIntervalSec, 30);
});
