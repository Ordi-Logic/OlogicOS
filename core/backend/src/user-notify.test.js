import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUserNotifier } from './system/user-notify.js';

const account = (over = {}) => ({ _id: 'u1', role: 'operator', allowedModules: '*', isActive: true, ...over });
const notice = (over = {}) => ({ ref: 'a1', token: 't'.repeat(43), expiresAt: new Date(Date.now() + 60_000), title: { fr: 'T', en: 'T' }, body: { fr: 'C', en: 'B' }, actions: ['approve', 'reject', 'autre'], ...over });

function setup(user) {
  const sent = [];
  const notifier = createUserNotifier({ users: { findById: async () => user } });
  notifier.addTransport(async (u, n) => sent.push(n));
  notifier.addTransport(async () => { throw new Error('transport en panne'); });
  return { notifier, sent };
}

test('notification d’action : module posé par le cœur, actions filtrées, transport en panne isolé', async () => {
  const { notifier, sent } = setup(account());
  assert.equal(await notifier.notify('mod', 'u1', notice({ moduleId: 'autre' })), true);
  assert.deepEqual([sent[0].moduleId, sent[0].actions], ['mod', ['approve', 'reject']]);
});

test('notification d’action : refusée si compte, module, identifiants ou échéance ne conviennent pas', async () => {
  for (const user of [null, account({ isActive: false }), account({ serviceOnly: true }), account({ allowedModules: ['autre'] })]) {
    const { notifier, sent } = setup(user);
    assert.equal(await notifier.notify('mod', 'u1', notice()), false);
    assert.equal(sent.length, 0);
  }
  const { notifier } = setup(account());
  for (const bad of [{ ref: '../x' }, { token: 'court' }, { expiresAt: new Date(Date.now() - 1) }]) assert.equal(await notifier.notify('mod', 'u1', notice(bad)), false);
});
