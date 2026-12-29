import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInstancesService } from './service.js';
import { createCrypto } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';
import { createAlertFanout } from '../system/alert-fanout.js';

const manifest = { id: 'phones', instanceQuota: { communityLimit: 3 }, instanceConfig: { schema: [] } };
const service = (edition) => createInstancesService({
  instances: memoryRepos().instances, crypto: createCrypto({ masterKey: Buffer.alloc(32, 1).toString('hex') }),
  registry: new Map([['phones', { status: 'loaded', manifest }]]),
  // Quota général saturé : il ne doit pas concerner un module à `instanceQuota`.
  license: { getStatus: () => ({ edition, state: edition }), canAddInstance: async () => ({ ok: false, limit: 5, current: 5 }), hasFeature: () => false },
});

test('instanceQuota : plafond propre en Community, illimité en Pro, réactivation comprise', async () => {
  const svc = service('community');
  const made = [];
  for (const name of ['a', 'b', 'c']) made.push(await svc.create('phones', { name, config: {} }, null));
  await assert.rejects(svc.create('phones', { name: 'd', config: {} }, null), { code: 'LICENSE_INSTANCE_LIMIT_REACHED', statusCode: 402 });
  await svc.update(made[0].id, { enabled: false });
  await svc.create('phones', { name: 'd', config: {} }, null);
  await assert.rejects(svc.update(made[0].id, { enabled: true }), { statusCode: 402 });
  const pro = service('pro');
  for (let i = 0; i < 6; i += 1) await pro.create('phones', { name: `p${i}`, config: {} }, null);
});

test('quotaExempt : création et réactivation malgré le quota général saturé', async () => {
  const svc = createInstancesService({
    instances: memoryRepos().instances, crypto: createCrypto({ masterKey: Buffer.alloc(32, 1).toString('hex') }),
    registry: new Map([['free', { status: 'loaded', manifest: { id: 'free', quotaExempt: true, instanceConfig: { schema: [] } } }]]),
    license: { getStatus: () => ({ edition: 'community', state: 'community' }), canAddInstance: async () => ({ ok: false, limit: 5, current: 5 }), hasFeature: () => false },
  });
  const inst = await svc.create('free', { name: 'a', config: {} }, null);
  await svc.update(inst.id, { enabled: false });
  await svc.update(inst.id, { enabled: true });
});

test('propriétaire : instance privée à ce compte', async () => {
  const inst = await service('pro').create('phones', { name: 'x', config: {}, visibility: 'private' }, { _id: 'u1' });
  assert.equal(inst.ownerId, 'u1');
  assert.equal(inst.visibility, 'private');
});

test('distribution des alertes : mêmes destinataires que le Web Push, contenu minimal, anti-répétition', async () => {
  const listeners = [];
  const sent = [];
  const accounts = { u1: { _id: 'u1', role: 'operator' }, u2: { _id: 'u2', role: 'operator' }, u3: { _id: 'u3', role: 'admin', isActive: false } };
  createAlertFanout({
    users: { findById: async (id) => accounts[id] ?? null }, instances: { findById: async () => ({ ownerId: 'u1', visibility: 'private' }) },
    bus: { onAny: (fn) => { listeners.push(fn); return () => {}; } },
  })({ users: async () => ['u1', 'u2', 'u3'], deliver: async (id, alert) => sent.push([id, alert]) });
  const ev = { type: 'phones.low', severity: 'warning', moduleId: 'phones', instanceId: 'i1', payload: { secret: 'x' } };
  for (let i = 0; i < 2; i += 1) { listeners[0](ev); await new Promise((r) => setTimeout(r, 10)); }
  listeners[0]({ ...ev, severity: 'info' });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(sent, [['u1', { severity: 'warning', type: 'phones.low', moduleId: 'phones' }]]);
});
