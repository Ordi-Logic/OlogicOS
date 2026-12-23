// Les collecteurs qui lisent un seuil via ctx.getInstanceAlertThreshold gardent leur valeur historique en repli.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needs, hasModule, moduleUrl } from '../test-module-paths.js';

// Collecteurs de modules d'éditions optionnelles : importés seulement s'ils sont présents.
const load = (id, rel) => (hasModule(id) ? import(moduleUrl(id, rel)) : {});
const { normFiltering } = await load('adguard-home', 'backend/collectors.js');
const { buildSnapshot: backupSnapshot } = await load('backup-monitor', 'backend/collect.js');
const { transitions: truenasTransitions } = await load('truenas', 'backend/collect.js');

test('adguard-home : ancienneté maximale des listes (7 j par défaut, surchargeable)', needs('adguard-home'), () => {
  const now = Date.parse('2026-01-20T00:00:00Z');
  const f = { filters: [{ id: 1, name: 'a', enabled: true, last_updated: '2026-01-15T00:00:00Z' }] }; // 5 jours
  assert.equal(normFiltering(f, now).lists[0].stale, false);
  assert.equal(normFiltering(f, now, 3 * 86_400_000).lists[0].stale, true);
});

test('backup-monitor : seuil d\'occupation datastore (85 % par défaut, surchargeable)', needs('backup-monitor'), () => {
  const data = { assets: [], jobs: [], datastores: [{ store: 'ds', usedPct: 88 }, { store: 'ds2', usedPct: 70 }], unavailable: [], extra: {} };
  const alerts = (highPct) => backupSnapshot({ data, now: Date.now(), maxAgeH: 24, ...(highPct ? { highPct } : {}) }).datastores.map((d) => d.alert);
  assert.deepEqual(alerts(), [true, false]);
  assert.deepEqual(alerts(95), [false, false]);
  assert.deepEqual(alerts(65), [true, true]);
});

test('truenas : température disque (50 °C par défaut, surchargeable)', needs('truenas'), () => {
  const snap = (tempC) => ({ pools: [], disks: [{ name: 'sda', tempC, pool: 'p' }], alerts: [], replication: [], cloudsync: [] });
  const run = (tempC, highTempC) => {
    const emitted = []; const st = {};
    if (highTempC) st.highTempC = highTempC;
    const ctx = { events: { emit: (type) => emitted.push(type) } };
    truenasTransitions(snap(30), ctx, { id: 'i' }, st); // amorçage
    truenasTransitions(snap(tempC), ctx, { id: 'i' }, st);
    return emitted.filter((t) => t === 'truenas.disk-high-temp').length;
  };
  assert.equal(run(48), 0);
  assert.equal(run(52), 1);
  assert.equal(run(48, 45), 1); // seuil abaissé à 45 °C
  assert.equal(run(52, 60), 0); // seuil relevé à 60 °C
});

test('linux-host-monitor : seuil d\'occupation disque (85 % par défaut, surchargeable)', async () => {
  const { transitions } = await import('../../../../modules/linux-host-monitor/backend/collect.js');
  const run = (diskHighPct) => {
    const emitted = [];
    const st = { diskHigh: new Set(), rebootRequired: false, failedUnits: new Set(), ...(diskHighPct ? { diskHighPct } : {}) };
    const snap = { rebootRequired: false, disks: [{ mount: '/', pct: 88 }], failedServices: [] };
    transitions(snap, st, { events: { emit: (type, payload) => emitted.push({ type, payload }) } }, { id: 'i' });
    return emitted.filter((e) => e.type.endsWith('disk-high'));
  };
  assert.equal(run().length, 1);
  assert.equal(run().at(0).payload.thresholdPct, 85);
  assert.equal(run(95).length, 0);
  assert.equal(run(80).at(0).payload.thresholdPct, 80);
});
