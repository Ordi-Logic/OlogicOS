import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placementOf, nodesOf, executionNodes, executionSatellites, normalizePlacement, pickActive, missingNodes, isHostedOn } from './placement.js';

const sats = new Set(['A', 'B', 'C']);
const resolveNode = async (id) => sats.has(id);

test('instance historique sans placement = mono-nœud d\'après satelliteId', () => {
  assert.deepEqual(placementOf({ satelliteId: 'A' }).nodes, ['A']);
  assert.deepEqual(placementOf({}).nodes, [null]);
  assert.equal(placementOf({ satelliteId: 'A' }).mode, 'single');
});

test('exécution : failover = nœud actif seul, réplication = tous les nœuds', () => {
  const f = { satelliteId: 'B', placement: { mode: 'failover', nodes: ['A', 'B'] } };
  assert.deepEqual(executionNodes(f), ['B']);
  assert.deepEqual(executionSatellites(f), ['B']);
  const r = { satelliteId: 'A', placement: { mode: 'replicated', nodes: [null, 'A', 'B'] } };
  assert.deepEqual(executionNodes(r), [null, 'A', 'B']);
  assert.deepEqual(executionSatellites(r), ['A', 'B']);
  assert.deepEqual(nodesOf(f), ['A', 'B']);
  assert.equal(isHostedOn(f, 'A', { activeOnly: true }), false);
  assert.equal(isHostedOn(f, 'A'), true);
});

test('validation : modes permis, nœuds distincts et existants, bornes', async () => {
  const ok = await normalizePlacement({ mode: 'failover', nodes: [null, 'A'], failback: true, graceSeconds: 10 }, { modes: ['single', 'failover'], resolveNode });
  assert.deepEqual(ok.placement, { mode: 'failover', nodes: [null, 'A'], failback: true, graceSeconds: 10 });
  const bad = async (input, modes = ['single', 'failover', 'replicated']) => (await normalizePlacement(input, { modes, resolveNode })).error;
  assert.equal(await bad({ mode: 'replicated', nodes: ['A', 'B'] }, ['single']), 'PLACEMENT_MODE_UNSUPPORTED');
  assert.equal(await bad({ mode: 'failover', nodes: ['A', 'A'] }), 'PLACEMENT_NODES_DUPLICATE');
  assert.equal(await bad({ mode: 'failover', nodes: ['A', 'ZZ'] }), 'SATELLITE_NOT_FOUND');
  assert.equal(await bad({ mode: 'failover', nodes: ['A'] }), 'PLACEMENT_NODES_INVALID');
  assert.equal(await bad({ mode: 'single', nodes: ['A', 'B'] }), 'PLACEMENT_NODES_INVALID');
  assert.equal(await bad({ mode: 'nope', nodes: ['A'] }), 'PLACEMENT_INVALID');
  assert.equal(await bad({ mode: 'failover', nodes: ['A', 'B'], graceSeconds: 1 }), 'PLACEMENT_INVALID');
  assert.equal(await bad({ mode: 'failover', nodes: Array.from({ length: 11 }, (_, i) => `S${i}`) }), 'PLACEMENT_NODES_INVALID');
  assert.equal((await normalizePlacement({ mode: 'replicated', nodes: ['A', 'B'], failback: true }, { modes: ['replicated'], resolveNode })).placement.failback, false);
});

test('nœud actif initial : premier en ligne (le maître l\'est toujours) ; ensemble source ⊇ consommateur', () => {
  assert.equal(pickActive(['A', 'B'], (n) => n === 'B'), 'B');
  assert.equal(pickActive(['A', null], () => false), null);
  assert.equal(pickActive(['A', 'B'], () => false), 'A');
  assert.deepEqual(missingNodes(['A', 'B', null], ['A']), ['B', null]);
});
