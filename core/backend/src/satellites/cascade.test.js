import test from 'node:test';
import assert from 'node:assert/strict';
import { createSatelliteCascade } from './cascade.js';

function setup({ sats, updater = {}, features = ['satellites'], online = null, selfUpdate = async () => ({}), busy = false } = {}) {
  const calls = []; const events = [];
  const cfg = { updater: { enabled: true, cascadeSatellites: true, maintenanceWindow: { enabled: false }, ...updater }, general: { timezone: 'UTC' } };
  const hub = { isOnline: (id) => (online ? online.includes(String(id)) : true), selfUpdate: async (id, tag) => { calls.push([String(id), tag]); return selfUpdate(id, tag); } };
  const c = createSatelliteCascade({
    service: { list: async () => sats }, hub, settings: { get: () => cfg }, license: { hasFeature: (f) => features.includes(f) },
    updater: { isBusy: () => busy }, bus: { emit: (e) => events.push(e) }, log: { warn() {} }, version: '0.10.0', timers: false,
  });
  return { c, calls, events };
}
const sat = (id, version, extra = {}) => ({ _id: id, name: `s${id}`, status: 'online', version, ...extra });

test('cascade : met à jour les satellites en retard vers la version du maître, jamais les autres', async () => {
  const { c, calls, events } = setup({ sats: [sat('1', '0.9.0'), sat('2', '0.10.0'), sat('3', '0.11.0'), sat('4', null), sat('5', '0.9.0', { status: 'revoked' })] });
  assert.deepEqual(await c.tick(), ['1']);
  assert.deepEqual(calls, [['1', 'v0.10.0']]);
  assert.equal(events[0].type, 'core.satellite.update_requested');
});

test('cascade : désactivée par défaut, sans licence satellites, ou pendant la mise à jour du maître', async () => {
  const sats = [sat('1', '0.9.0')];
  assert.deepEqual(await setup({ sats, updater: { cascadeSatellites: false } }).c.tick(), []);
  assert.deepEqual(await setup({ sats, features: [] }).c.tick(), []);
  assert.deepEqual(await setup({ sats, busy: true }).c.tick(), []);
  assert.deepEqual(await setup({ sats, updater: { enabled: false } }).c.tick(), []);
});

test('cascade : hors ligne ignoré ; parallélisme borné à 2 en tenant compte des mises à jour en cours', async () => {
  const sats = [sat('1', '0.9.0'), sat('2', '0.9.0'), sat('3', '0.9.0'), sat('4', '0.9.0')];
  assert.deepEqual(await setup({ sats, online: ['2', '3', '4'] }).c.tick(), ['2', '3']);
  const busy = [sat('1', '0.9.0', { lastUpdate: { status: 'running', to: '0.10.0', at: new Date() } }), sat('2', '0.9.0'), sat('3', '0.9.0')];
  assert.deepEqual(await setup({ sats: busy }).c.tick(), ['2']);
});

test('cascade : pas de nouvel essai après un échec ou un retour arrière pour la même version', async () => {
  const sats = [sat('1', '0.9.0', { lastUpdate: { status: 'rolled_back', to: '0.10.0', at: new Date() } }), sat('2', '0.9.0', { lastUpdate: { status: 'failed', to: '0.9.5', at: new Date() } })];
  assert.deepEqual(await setup({ sats }).c.tick(), ['2']); // l'échec vers une autre version ne bloque pas
});

test('cascade : refus durable (MANUAL_REQUIRED) signalé une fois puis non retenté ; hors ligne/timeout retenté', async () => {
  const sats = [sat('1', '0.9.0')];
  const t = setup({ sats, selfUpdate: async () => { throw Object.assign(new Error('x'), { code: 'MANUAL_REQUIRED' }); } });
  assert.deepEqual(await t.c.tick(), []);
  assert.deepEqual(await t.c.tick(), []);
  assert.equal(t.calls.length, 1);
  assert.deepEqual([t.events[0].type, t.events[0].payload.code], ['core.satellite.update_failed', 'MANUAL_REQUIRED']);
  const r = setup({ sats, selfUpdate: async () => { throw Object.assign(new Error('x'), { code: 'SATELLITE_TIMEOUT' }); } });
  await r.c.tick(); await r.c.tick();
  assert.equal(r.calls.length, 2);
});

test('cascade : repli sur la mise à jour pilotée par le maître quand le satellite répond MANUAL_REQUIRED', async () => {
  const started = [];
  const mk = (masterUpdate) => {
    const cfg = { updater: { enabled: true, cascadeSatellites: true, maintenanceWindow: { enabled: false } }, general: { timezone: 'UTC' } };
    return createSatelliteCascade({ service: { list: async () => [sat('1', '0.9.0')] }, hub: { isOnline: () => true, selfUpdate: async () => { throw Object.assign(new Error('x'), { code: 'MANUAL_REQUIRED' }); } },
      masterUpdate, settings: { get: () => cfg }, license: { hasFeature: () => true }, bus: { emit() {} }, log: { warn() {} }, version: '0.10.0', timers: false });
  };
  assert.deepEqual(await mk({ start: async (id, tag) => { started.push([id, tag]); } }).tick(), ['1']);
  assert.deepEqual(started, [['1', 'v0.10.0']]);
  assert.deepEqual(await mk(null).tick(), []); // sans repli : refus durable comme avant
});
