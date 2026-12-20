import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canSee, canManage, visibilityOf, filterVisible } from './ownership.js';

const admin = { _id: 'a', role: 'admin' };
const alice = { _id: 'u1', role: 'operator' };
const bob = { _id: 'u2', role: 'operator' };
const priv = { ownerId: 'u1', visibility: 'private' };
const shared = { ownerId: 'u1', visibility: 'shared' };

test('matrice canSee / canManage', () => {
  assert.equal(canSee(alice, priv), true);
  assert.equal(canSee(bob, priv), false);
  assert.equal(canSee(admin, priv), true);
  assert.equal(canSee(null, priv), true, 'appel système jamais filtré');
  assert.equal(canSee(bob, shared), true);
  assert.equal(canManage(bob, shared), false, 'partagé = lecture + usage');
  assert.equal(canManage(alice, shared), true);
  assert.equal(canManage(admin, shared), true);
  assert.equal(canManage(null, priv), true);
});

test('sans champ visibility : partagé (migration sans régression)', () => {
  assert.equal(visibilityOf({}), 'shared');
  assert.equal(canSee(bob, { ownerId: null }), true);
  assert.equal(canManage(bob, { ownerId: null }), false);
});

test('filterVisible', () => {
  assert.deepEqual(filterVisible(bob, [priv, shared]), [shared]);
  assert.deepEqual(filterVisible(null, [priv, shared]), [priv, shared]);
});
