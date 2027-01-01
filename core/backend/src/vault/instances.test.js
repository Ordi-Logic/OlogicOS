// Liaisons coffre ↔ instances, à travers le vrai service d'instances.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCrypto } from '../crypto/index.js';
import { createInstancesService } from '../instances/service.js';
import { memoryRepos } from '../test-helpers.js';
import { createMemoryVaultRepo } from './repo.js';
import { createVaultService } from './vaultService.js';

const crypto = createCrypto({ masterKey: 'c'.repeat(64) });
const admin = { _id: 'u-admin', email: 'admin@t', role: 'admin' };
const op = { _id: 'u-op', email: 'op@t', role: 'operator', allowedModules: '*' };
const manifest = {
  id: 'demo',
  instanceConfig: {
    schema: [
      { key: 'host', type: 'string', required: true },
      { key: 'username', type: 'string', required: true },
      { key: 'authType', type: 'select', options: ['password', 'privateKey'] },
      { key: 'password', type: 'secret', encrypted: true, required: true },
      { key: 'privateKey', type: 'secret', encrypted: true },
    ],
    credentialSlots: [{ id: 'ssh', label: { fr: 'SSH', en: 'SSH' }, accepts: [
      { type: 'username_password', map: { username: 'username', password: 'password' }, set: { authType: 'password' } },
    ] }],
  },
};

async function setup() {
  const repos = memoryRepos();
  const registry = new Map([['demo', { status: 'loaded', manifest }]]);
  const vault = createVaultService({ repo: createMemoryVaultRepo(), crypto, instances: repos.instances, registry });
  const service = createInstancesService({ instances: repos.instances, crypto, registry, vault });
  const mk = (label, password, accessControl) => vault.create(admin, { type: 'username_password', label, secretPayload: { username: 'svc', password }, ...(accessControl ? { accessControl } : {}) });
  return { repos, vault, service, mk, cred: await mk('partagé', 'secret-coffre') };
}
const create = (service, name, extra = {}) => service.create('demo', { name, config: { host: '10.0.0.5' }, ...extra }, admin);

test('création liée : champs requis couverts, rien de secret stocké ni exposé', async () => {
  const { service, repos, cred } = await setup();
  const pub = await create(service, 'A', { vaultBindings: { ssh: cred.id } });
  assert.deepEqual(pub.vaultBindings, { ssh: cred.id });
  assert.equal(pub.config.username, 'svc');
  assert.ok(!JSON.stringify([pub, repos.instances._all]).includes('secret-coffre'));
  const run = await service.getDecrypted(pub.id, 'demo');
  assert.equal(run.config.password, 'secret-coffre');
  assert.equal(run.config.authType, 'password');
});

test('rotation : deux instances liées voient le nouveau secret au déchiffrement suivant', async () => {
  const { service, vault, cred } = await setup();
  const a = await create(service, 'A', { vaultBindings: { ssh: cred.id } });
  const b = await create(service, 'B', { vaultBindings: { ssh: cred.id } });
  await vault.update(admin, cred.id, { secretPayload: { username: 'svc', password: 'tourné' } });
  for (const i of [a, b]) assert.equal((await service.getDecrypted(i.id)).config.password, 'tourné');
});

test('instance sans liaison : comportement inchangé', async () => {
  const { service } = await setup();
  const pub = await service.create('demo', { name: 'L', config: { host: 'h', username: 'x', password: 'local' } }, admin);
  assert.deepEqual(pub.vaultBindings, {});
  assert.deepEqual((await service.getDecrypted(pub.id)).config, { host: 'h', username: 'x', password: 'local' });
  await assert.rejects(service.create('demo', { name: 'M', config: { host: 'h', username: 'x' } }, admin), (e) => e.statusCode === 400 && e.details.includes('password: requis'));
});

test('passage local → coffre : le secret local est effacé ; retour au local : secret exigé', async () => {
  const { service, repos, cred } = await setup();
  const pub = await service.create('demo', { name: 'L', config: { host: 'h', username: 'x', password: 'local' } }, admin);
  await service.update(pub.id, { vaultBindings: { ssh: cred.id } });
  assert.deepEqual(repos.instances._all[0].secrets, {});
  await assert.rejects(service.update(pub.id, { vaultBindings: { ssh: null } }), (e) => e.statusCode === 400);
  const back = await service.update(pub.id, { vaultBindings: { ssh: null }, config: { username: 'x', password: 'local2' } });
  assert.deepEqual(back.vaultBindings, {});
  assert.equal((await service.getDecrypted(pub.id)).config.password, 'local2');
});

test('changement d\'hôte : la liaison doit être reconfirmée', async () => {
  const { service, cred } = await setup();
  const pub = await create(service, 'A', { vaultBindings: { ssh: cred.id } });
  await assert.rejects(service.update(pub.id, { config: { host: '6.6.6.6' } }), (e) => e.statusCode === 400 && e.details.some((d) => d.includes('reconfirmer')));
  assert.equal((await service.get(pub.id)).config.host, '10.0.0.5');
  assert.equal((await service.update(pub.id, { config: { host: '6.6.6.6' }, vaultBindings: { ssh: cred.id } })).config.host, '6.6.6.6');
});

test('entrée inexistante, slot inconnu : refusés', async () => {
  const { service, cred } = await setup();
  await assert.rejects(create(service, 'A', { vaultBindings: { ssh: 'nope' } }), (e) => e.code === 'CREDENTIAL_NOT_FOUND');
  await assert.rejects(create(service, 'A', { vaultBindings: { bogus: cred.id } }), (e) => e.code === 'VAULT_INCOMPATIBLE');
});

test('suppression refusée tant qu\'une instance, même désactivée, est liée', async () => {
  const { service, vault, cred } = await setup();
  const pub = await create(service, 'A', { vaultBindings: { ssh: cred.id }, enabled: false });
  await assert.rejects(vault.remove(admin, cred.id), (e) => e.code === 'CREDENTIAL_IN_USE' && e.vault.instances[0].name === 'A');
  await service.remove(pub.id);
  assert.deepEqual(await vault.remove(admin, cred.id), { ok: true });
});

test('course : lier et supprimer en même temps ne laisse jamais de référence orpheline', async () => {
  const { service, vault, cred } = await setup();
  const [c, d] = await Promise.allSettled([create(service, 'A', { vaultBindings: { ssh: cred.id } }), vault.remove(admin, cred.id)]);
  assert.notEqual(c.status === 'fulfilled', d.status === 'fulfilled');
});

test('operator : attache en Blind-Use uniquement vers une cible autorisée, ne détache pas', async () => {
  const { service, mk, repos, cred } = await setup();
  const blind = await mk('blind', 'secret-blind', { allowBlindUseForOperators: true, allowedTargets: ['10.0.0.0/24'] });
  const open = await mk('sans cible', 's', { allowBlindUseForOperators: true });
  const inside = await create(service, 'A', { vaultBindings: { ssh: cred.id } });
  const outside = await service.create('demo', { name: 'B', config: { host: '6.6.6.6', username: 'x', password: 'local' } }, admin);

  const out = await service.setVaultBindings(inside.id, { ssh: blind.id }, op);
  assert.deepEqual(out.vaultBindings, { ssh: blind.id });
  assert.ok(!JSON.stringify(out).includes('secret-blind'));
  await assert.rejects(service.setVaultBindings(outside.id, { ssh: blind.id }, op), (e) => e.code === 'VAULT_TARGET_NOT_ALLOWED');
  assert.ok(repos.instances._all.find((i) => i._id === outside.id).secrets.password, 'un refus ne touche pas au secret local');
  await assert.rejects(service.setVaultBindings(inside.id, { ssh: open.id }, op), (e) => e.code === 'VAULT_TARGET_NOT_ALLOWED');
  await assert.rejects(service.setVaultBindings(inside.id, { ssh: cred.id }, op), (e) => e.statusCode === 404, 'entrée invisible pour l\'operator');
  await assert.rejects(service.setVaultBindings(inside.id, { ssh: null }, op), (e) => e.code === 'VAULT_FORBIDDEN');
});

test('propriété : instance partagée par défaut, propriétaire = créateur, visibilité modifiable', async () => {
  const { service } = await setup();
  const pub = await service.create('demo', { name: 'P', config: { host: 'h', username: 'x', password: 'pw' } }, op);
  assert.deepEqual([pub.ownerId, pub.visibility], ['u-op', 'shared']);
  const priv = await service.create('demo', { name: 'Q', visibility: 'private', config: { host: 'h', username: 'x', password: 'pw' } }, op);
  assert.equal(priv.visibility, 'private');
  assert.equal((await service.update(priv.id, { visibility: 'shared' }, op)).visibility, 'shared');
  await assert.rejects(service.update(priv.id, { visibility: 'public' }, op), (e) => e.statusCode === 400);
});

test('instance partagée + identifiant privé : le système l\'utilise, un autre utilisateur ne peut ni le lier ni le voir', async () => {
  const { service, vault } = await setup();
  const other = { _id: 'u-op2', email: 'o2@t', role: 'operator', allowedModules: '*' };
  const mine = await vault.create(op, { type: 'username_password', label: 'privé', secretPayload: { username: 'svc', password: 'pw-prive' } });
  const inst = await service.create('demo', { name: 'S', config: { host: 'h' }, vaultBindings: { ssh: mine.id } }, op);
  assert.equal(inst.visibility, 'shared');
  assert.equal((await service.getDecrypted(inst.id, 'demo')).config.password, 'pw-prive', 'accès système');
  assert.ok(!JSON.stringify(inst).includes('pw-prive'));
  await assert.rejects(service.create('demo', { name: 'T', config: { host: 'h' }, vaultBindings: { ssh: mine.id } }, other), (e) => e.statusCode === 404);
  await assert.rejects(service.setVaultBindings(inst.id, { ssh: mine.id }, other), (e) => e.statusCode === 404);
  assert.deepEqual(await vault.list(other), []);
});

test('identifiant privé d\'autrui : un administrateur ne peut ni le lier ni rediriger le secret, seulement le détacher', async () => {
  const { service, vault } = await setup();
  const mine = await vault.create(op, { type: 'username_password', label: 'privé', secretPayload: { username: 'svc', password: 'pw-prive' } });
  const inst = await service.create('demo', { name: 'S', config: { host: '10.0.0.5' }, vaultBindings: { ssh: mine.id } }, op);
  await assert.rejects(service.create('demo', { name: 'T', config: { host: '6.6.6.6' }, vaultBindings: { ssh: mine.id } }, admin), (e) => e.statusCode === 404);
  // Nouvel hôte : la liaison doit être reconfirmée, ce qu'il ne peut pas faire.
  await assert.rejects(service.update(inst.id, { config: { host: '6.6.6.6' } }, admin), (e) => e.statusCode === 400);
  await assert.rejects(service.update(inst.id, { config: { host: '6.6.6.6' }, vaultBindings: { ssh: mine.id } }, admin), (e) => e.statusCode === 404);
  assert.equal((await service.get(inst.id)).config.host, '10.0.0.5');
  const back = await service.update(inst.id, { config: { username: 'x', password: 'autre' }, vaultBindings: { ssh: null } }, admin);
  assert.deepEqual(back.vaultBindings, {});
});
