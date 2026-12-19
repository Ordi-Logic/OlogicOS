import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClusterCoordinator } from './coordinator.js';

function harness(inst, { online = new Set() } = {}) {
  const docs = [{ _id: 'i1', moduleId: 'web-server', name: 'site', enabled: true, ...inst }];
  const events = []; const moved = []; let changed = 0; let now = 1_000_000;
  const co = createClusterCoordinator({
    instancesRepo: { list: async () => docs, update: async (id, { set }) => { Object.assign(docs[0], set); return docs[0]; } },
    isOnline: (id) => online.has(id), bus: { emit: (e) => events.push(e) },
    hooks: { moved: async (m, id, { satelliteId }) => { moved.push(satelliteId); }, changed: async () => { changed++; } },
    clock: () => now,
  });
  return { co, docs, events, moved, online, advance: (s) => { now += s * 1000; }, changes: () => changed };
}

test('failover : le nœud actif tombe, bascule seulement après le délai de grâce, ancien nœud libéré avant', async () => {
  const h = harness({ satelliteId: 'A', placement: { mode: 'failover', nodes: ['A', 'B'], graceSeconds: 30 } }, { online: new Set(['B']) });
  await h.co.tick();
  assert.equal(h.docs[0].satelliteId, 'A', 'pas de bascule avant le délai');
  h.advance(29); await h.co.tick();
  assert.equal(h.docs[0].satelliteId, 'A');
  h.advance(2); await h.co.tick();
  assert.equal(h.docs[0].satelliteId, 'B');
  assert.deepEqual(h.moved, ['A']);
  assert.equal(h.changes(), 1);
  const ev = h.events.find((e) => e.type === 'core.cluster.failover');
  assert.equal(ev.payload.from, 'A'); assert.equal(ev.payload.to, 'B'); assert.equal(ev.payload.reason, 'NODE_OFFLINE');
});

test('failover : retour du nœud avant le délai = aucune bascule (hystérésis)', async () => {
  const h = harness({ satelliteId: 'A', placement: { mode: 'failover', nodes: ['A', 'B'], graceSeconds: 30 } }, { online: new Set(['B']) });
  await h.co.tick(); h.advance(20); h.online.add('A'); await h.co.tick(); h.online.delete('A'); h.advance(20); await h.co.tick();
  assert.equal(h.docs[0].satelliteId, 'A', 'le compteur est reparti de zéro');
  assert.equal(h.events.filter((e) => e.type === 'core.cluster.failover').length, 0);
});

test('failover : le maître est un nœud toujours en ligne ; aucun secours = dégradé, pas de bascule', async () => {
  const h = harness({ satelliteId: 'A', placement: { mode: 'failover', nodes: ['A', null], graceSeconds: 5 } });
  await h.co.tick(); h.advance(6); await h.co.tick();
  assert.equal(h.docs[0].satelliteId, null);
  const h2 = harness({ satelliteId: 'A', placement: { mode: 'failover', nodes: ['A', 'B'], graceSeconds: 5 } });
  await h2.co.tick(); h2.advance(6); await h2.co.tick();
  assert.equal(h2.docs[0].satelliteId, 'A');
  assert.ok(h2.events.some((e) => e.type === 'core.cluster.degraded'));
});

test('failback : retour au nœud prioritaire seulement après stabilité, et seulement si demandé', async () => {
  for (const failback of [true, false]) {
    const h = harness({ satelliteId: 'B', placement: { mode: 'failover', nodes: ['A', 'B'], graceSeconds: 10, failback } }, { online: new Set(['A', 'B']) });
    await h.co.tick(); h.advance(5); await h.co.tick();
    assert.equal(h.docs[0].satelliteId, 'B', 'pas encore stable');
    h.advance(6); await h.co.tick();
    assert.equal(h.docs[0].satelliteId, failback ? 'A' : 'B');
    if (failback) assert.equal(h.events.find((e) => e.type === 'core.cluster.failover').payload.reason, 'FAILBACK');
  }
});

test('réplication : satelliteId (référence) suit le premier nœud en ligne ; dégradé puis rétabli', async () => {
  const h = harness({ satelliteId: 'A', placement: { mode: 'replicated', nodes: ['A', 'B'] } }, { online: new Set(['B']) });
  await h.co.tick();
  assert.equal(h.docs[0].satelliteId, 'B');
  assert.equal(h.events.filter((e) => e.type === 'core.cluster.degraded').length, 1);
  h.online.add('A'); await h.co.tick();
  assert.ok(h.events.some((e) => e.type === 'core.cluster.recovered'));
  const st = await h.co.status();
  assert.equal(st[0].mode, 'replicated'); assert.equal(st[0].nodes.length, 2);
});

test('instance désactivée ou mono-nœud : ignorée', async () => {
  const h = harness({ satelliteId: 'A', enabled: false, placement: { mode: 'failover', nodes: ['A', 'B'], graceSeconds: 5 } }, { online: new Set(['B']) });
  await h.co.tick(); h.advance(60); await h.co.tick();
  assert.equal(h.docs[0].satelliteId, 'A'); assert.equal(h.events.length, 0);
});
