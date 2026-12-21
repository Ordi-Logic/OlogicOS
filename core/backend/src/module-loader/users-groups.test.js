// Façade `ctx.users` : groupes (`resolveGroup`), droits effectifs et comptes de service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUsersFacade } from './users-facade.js';
import { createMemoryGroupsRepo } from '../repos/groups.js';
import { createGroupResolver } from '../auth/groups.js';
import { hashPassword } from '../auth/password.js';

test('resolveGroup : membres actifs seulement, comptes de service inclus ; verifyPassword fonctionne pour un compte de service', async () => {
  const groups = createMemoryGroupsRepo();
  const g = await groups.create({ name: 'Backups', allowedModules: ['mod-a'] });
  const hash = await hashPassword('portail-secret');
  const rows = [
    { _id: 'u1', passwordHash: hash, isActive: true, groupIds: [g.id], role: 'viewer', allowedModules: [] },
    { _id: 'u2', passwordHash: hash, isActive: true, groupIds: [g.id], serviceOnly: true, role: 'viewer', allowedModules: [] },
    { _id: 'u3', passwordHash: hash, isActive: false, groupIds: [g.id], role: 'viewer' },
    { _id: 'u4', passwordHash: hash, isActive: true, groupIds: [], role: 'viewer' },
  ];
  const users = { findById: async (id) => rows.find((u) => u._id === id) ?? null, list: async () => rows };
  const facade = createUsersFacade({ users, crypto: null, groups, groupResolver: createGroupResolver(groups) });
  assert.deepEqual((await facade.resolveGroup(g.id)).memberIds, ['u1', 'u2']);
  assert.equal(await facade.resolveGroup('absent'), null);
  const r = await facade.resolve('u2');
  assert.equal(r.serviceOnly, true);
  assert.deepEqual(r.allowedModules, ['mod-a']);
  assert.deepEqual((await facade.verifyPassword('u2', 'portail-secret')), { ok: true });
  assert.equal((await facade.verifyPassword('u2', 'mauvais')).ok, false);
});
