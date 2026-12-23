import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServiceGateway } from './service-gateway.js';
import { delegable } from './delegable.js';
import { enc, dec } from './wire.js';

const registry = new Map([
  ['traefik', { moduleId: 'traefik', status: 'loaded', manifest: { id: 'traefik', permissions: ['docker:federate', 'exposure:read'] } }],
  ['other', { moduleId: 'other', status: 'loaded', manifest: { id: 'other', permissions: [] } }],
  ['docker-manager', { moduleId: 'docker-manager', status: 'loaded', manifest: { federation: { docker: { hostKey: 'host', connectionTypeKey: 'type' } } } }],
]);
const instances = [
  { id: 'd1', moduleId: 'docker-manager', name: 'mine', config: { host: '10.0.0.1', type: 'tcp-proxy' }, satelliteId: 's1' },
  { id: 'd2', moduleId: 'docker-manager', name: 'theirs', config: { host: '10.0.0.2', type: 'tcp-proxy' }, satelliteId: 's2' },
];
const gateway = createServiceGateway({
  registry,
  listInstances: async ({ moduleId } = {}) => instances.filter((i) => !moduleId || i.moduleId === moduleId),
  getInstanceAny: async (id) => instances.find((i) => i.id === id),
  hostedModules: async () => new Set(['traefik', 'other']),
  owns: async (sid, iid) => instances.some((i) => i.id === iid && i.satelliteId === sid),
  exposure: { list: async () => [{ instanceId: 'd1' }, { instanceId: 'd2' }] },
});
const call = (service, op, moduleId = 'traefik', args = {}) => gateway.handle('s1', { service, op, moduleId, args: enc(args) });

test('satellite : seulement ses hôtes Docker et ses expositions', async () => {
  const list = await call('dockerHosts', 'list');
  assert.deepEqual(dec(list.value).map((h) => h.name), ['mine']);
  assert.deepEqual(dec((await call('exposure', 'list')).value).map((x) => x.instanceId), ['d1']);
  assert.equal(dec((await call('dockerHosts', 'resolve', 'traefik', { id: 'd1' })).value).host, '10.0.0.1');
  assert.equal((await call('dockerHosts', 'resolve', 'traefik', { id: 'd2' })).ok, false);
});

test('satellite : module sans la permission refusé ; traefik délégable', async () => {
  assert.equal((await call('dockerHosts', 'list', 'other')).ok, false);
  assert.equal((await call('exposure', 'list', 'other')).ok, false);
  assert.equal(delegable(registry.get('traefik').manifest).ok, true);
});
