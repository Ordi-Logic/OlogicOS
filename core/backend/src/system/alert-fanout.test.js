import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAlertFanout } from './alert-fanout.js';
import { createBus } from '../events/bus.js';

test('un envoi en échec ne prive pas les destinataires suivants', async () => {
  const bus = createBus(); const got = []; const logs = [];
  const users = { findById: async (id) => ({ _id: id, role: 'admin' }) };
  createAlertFanout({ users, instances: { findById: async () => null }, bus, log: { warn: (o) => logs.push(o) } })({
    users: () => ['a', 'b', 'c'],
    deliver: async (id) => { if (id === 'a') throw Object.assign(new Error('secret'), { code: 'CONNECT' }); got.push(id); },
  });
  bus.emit({ type: 'demo.down', severity: 'critical', moduleId: 'demo' });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(got, ['b', 'c']);
  assert.ok(logs.length === 1 && !JSON.stringify(logs).includes('secret'));
});
