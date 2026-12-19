// Placement multi-nœuds : validation, licence `cluster`, rétro-compatibilité de `satelliteId`, libération des nœuds retirés.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInstancesService } from './service.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';

const manifest = (satellite) => ({ id: 'demo', instanceConfig: { schema: [{ key: 'host', type: 'string', required: true }] }, ...(satellite ? { satellite } : {}) });
function setup({ features = ['satellites', 'cluster'], satellite = { placement: { modes: ['failover', 'replicated'] } }, online = [] } = {}) {
  const moved = []; const sats = new Map([['A', { _id: 'A', status: 'online' }], ['B', { _id: 'B', status: 'online' }], ['R', { _id: 'R', status: 'revoked' }]]);
  const service = createInstancesService({
    instances: memoryRepos().instances, crypto: createCrypto({ masterKey: Buffer.alloc(32, 1).toString('hex') }),
    registry: new Map([['demo', { status: 'loaded', manifest: manifest(satellite) }]]),
    license: { hasFeature: (f) => features.includes(f), getStatus: () => ({ edition: 'pro' }), canAddInstance: async () => ({ ok: true }) },
    satellites: { get: async (id) => sats.get(id) ?? null }, isNodeOnline: (id) => online.includes(id),
    hooks: { moved: async (m, id, { satelliteId }) => { moved.push(satelliteId); } },
  });
  return { service, moved };
}
const mk = (service, extra) => service.create('demo', { name: `i${Math.random()}`, config: { host: 'h' }, ...extra });

test('création répliquée : placement stocké, satelliteId = premier nœud en ligne, exposé publiquement', async () => {
  const { service } = setup({ online: ['B'] });
  const i = await mk(service, { placement: { mode: 'replicated', nodes: ['A', 'B', null] } });
  assert.equal(i.placement.mode, 'replicated'); assert.deepEqual(i.placement.nodes, ['A', 'B', null]);
  assert.equal(i.satelliteId, 'B');
});

test('rétro-compatibilité : satelliteId seul = single ; sans rien = maître', async () => {
  const { service } = setup();
  const a = await mk(service, { satelliteId: 'A' });
  assert.deepEqual([a.placement.mode, a.placement.nodes, a.satelliteId], ['single', ['A'], 'A']);
  const m = await mk(service, {});
  assert.deepEqual([m.placement.nodes, m.satelliteId], [[null], null]);
});

test('refus : licence cluster absente (402), mode non déclaré par le module, satellite révoqué ou inconnu', async () => {
  await assert.rejects(mk(setup({ features: ['satellites'] }).service, { placement: { mode: 'failover', nodes: ['A', 'B'] } }), (e) => e.statusCode === 402 && e.license.feature === 'cluster');
  await assert.rejects(mk(setup({ satellite: null }).service, { placement: { mode: 'failover', nodes: ['A', 'B'] } }), (e) => e.statusCode === 400 && e.message === 'PLACEMENT_MODE_UNSUPPORTED');
  await assert.rejects(mk(setup().service, { placement: { mode: 'failover', nodes: ['A', 'R'] } }), (e) => e.statusCode === 404);
  await assert.rejects(mk(setup().service, { placement: { mode: 'failover', nodes: ['A', 'ZZ'] } }), (e) => e.statusCode === 404);
  // Un placement mono-nœud ne demande pas la licence cluster.
  await mk(setup({ features: ['satellites'] }).service, { placement: { mode: 'single', nodes: ['A'] } });
});

test('modification : nœuds retirés libérés, retour mono-nœud efface placement et état', async () => {
  const { service, moved } = setup({ online: ['A', 'B'] });
  const i = await mk(service, { placement: { mode: 'replicated', nodes: ['A', 'B'] } });
  const u = await service.update(i.id, { placement: { mode: 'failover', nodes: ['B', null] } });
  assert.deepEqual(moved, ['A']); assert.equal(u.placement.mode, 'failover');
  moved.length = 0;
  const back = await service.update(i.id, { satelliteId: null });
  assert.equal(back.placement.mode, 'single'); assert.deepEqual(back.placement.nodes, [null]);
  assert.deepEqual(moved.sort(), ['B']);
});

test('suppression : chaque nœud libère son état', async () => {
  const gone = [];
  const { service } = setup({ online: ['A'] });
  const i = await mk(service, { placement: { mode: 'replicated', nodes: ['A', 'B', null] } });
  const s2 = createInstancesService({ instances: { findById: async () => ({ _id: i.id, moduleId: 'demo', satelliteId: 'A', placement: i.placement }), delete: async () => {} }, crypto: {}, registry: new Map([['demo', { status: 'loaded', manifest: manifest() }]]), hooks: { removed: async (m, id, { satelliteId }) => { gone.push(satelliteId); } } });
  await s2.remove(i.id);
  assert.deepEqual(new Set(gone), new Set([null, 'A', 'B']));
});

test('source de fichiers : un consommateur multi-nœuds exige une source présente sur tous ses nœuds (et inversement)', async () => {
  const sats = new Map([['A', { _id: 'A' }], ['B', { _id: 'B' }]]);
  const repo = memoryRepos().instances;
  const registry = new Map([
    ['fm', { status: 'loaded', manifest: { id: 'fm', satellite: { placement: { modes: ['replicated'] } }, instanceConfig: { schema: [{ key: 'path', type: 'string' }] } } }],
    ['web', { status: 'loaded', manifest: { id: 'web', satellite: { placement: { modes: ['replicated', 'failover'] } }, instanceConfig: { schema: [{ key: 'source', type: 'string', storageSource: true }] } } }],
  ]);
  const service = createInstancesService({
    instances: repo, crypto: createCrypto({ masterKey: Buffer.alloc(32, 1).toString('hex') }), registry,
    license: { hasFeature: () => true, getStatus: () => ({ edition: 'enterprise' }), canAddInstance: async () => ({ ok: true }) },
    satellites: { get: async (id) => sats.get(id) ?? null }, isNodeOnline: () => true,
  });
  const src = await service.create('fm', { name: 's', config: {}, placement: { mode: 'replicated', nodes: ['A'] .concat([null]) } });
  const ref = `fm:${src.id}`;
  await assert.rejects(service.create('web', { name: 'w1', config: { source: ref }, placement: { mode: 'replicated', nodes: ['A', 'B'] } }), (e) => e.message === 'SOURCE_NOT_ON_NODES' && e.details.nodes[0] === 'B');
  const w = await service.create('web', { name: 'w2', config: { source: ref }, placement: { mode: 'replicated', nodes: ['A', null] } });
  assert.equal(w.placement.nodes.length, 2);
  await assert.rejects(service.update(src.id, { placement: { mode: 'replicated', nodes: ['A', 'B'] } }), (e) => e.statusCode === 409 && e.message === 'SOURCE_IN_USE_ON_NODES');
  await service.update(src.id, { placement: { mode: 'replicated', nodes: ['A', null, 'B'] } }); // élargir reste permis
  // Mono-nœud : aucune contrainte nouvelle (comportement historique conservé).
  await service.create('web', { name: 'w3', config: { source: ref }, satelliteId: 'B' });
});
