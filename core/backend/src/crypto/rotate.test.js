import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCrypto } from './index.js';
import { rotateSecrets } from './rotate.js';
import { memoryRepos } from '../test-helpers.js';

const K1 = 'a1'.repeat(32); const K2 = 'b2'.repeat(32);
const old = createCrypto({ masterKey: K1, masterKeyId: 'k1' });
const now = createCrypto({ masterKey: K2, masterKeyId: 'k2', oldKeys: `k1:${K1}` });
const aad = (m, i, f) => `${m}:${i}:${f}`;

async function seed(repos, { moduleId = 'm', id, secrets }) {
  await repos.instances.insert({ _id: id, moduleId, name: id, enabled: true, config: {}, secrets: Object.fromEntries(Object.entries(secrets).map(([f, v]) => [f, old.encrypt(v, aad(moduleId, id, f))])), status: 'unknown' });
}

test('rotation : tout est rechiffré avec la clé courante et reste lisible', async () => {
  const { instances } = memoryRepos();
  await seed({ instances }, { id: 'i1', secrets: { token: 'T-1', pass: 'P-1' } });
  await seed({ instances }, { id: 'i2', secrets: { token: 'T-2' } });
  const r = await rotateSecrets({ instances, crypto: now });
  assert.deepEqual([r.instances, r.secrets, r.rotated, r.upToDate, r.conflicts, r.failed.length], [2, 3, 3, 0, 0, 0]);
  for (const i of instances._all) for (const [f, p] of Object.entries(i.secrets)) assert.equal(p.v, 'k2');
  assert.equal(now.decrypt(instances._all[0].secrets.token, aad('m', 'i1', 'token')), 'T-1');
  // Sans l'ancienne clé, tout doit rester lisible : on peut la retirer.
  const only = createCrypto({ masterKey: K2, masterKeyId: 'k2' });
  assert.equal(only.decrypt(instances._all[1].secrets.token, aad('m', 'i2', 'token')), 'T-2');
});

test('rotation idempotente ; simulation sans écriture', async () => {
  const { instances } = memoryRepos();
  await seed({ instances }, { id: 'i1', secrets: { token: 'T' } });
  const before = structuredClone(instances._all[0].secrets);
  const dry = await rotateSecrets({ instances, crypto: now, dryRun: true });
  assert.equal(dry.rotated, 1);
  assert.deepEqual(instances._all[0].secrets, before);
  await rotateSecrets({ instances, crypto: now });
  const second = await rotateSecrets({ instances, crypto: now });
  assert.deepEqual([second.rotated, second.upToDate], [0, 1]);
});

test('un secret illisible est signalé sans bloquer les autres, ni fuiter sa valeur', async () => {
  const { instances } = memoryRepos();
  await seed({ instances }, { id: 'i1', secrets: { token: 'SECRET-A' } });
  await seed({ instances }, { id: 'i2', secrets: { token: 'SECRET-B' } });
  instances._all[0].secrets.token.v = 'k0'; // clé inconnue
  instances._all[1].secrets.token.ct = Buffer.from('altéré').toString('base64'); // chiffré altéré
  await seed({ instances }, { id: 'i3', secrets: { token: 'SECRET-C' } });
  const r = await rotateSecrets({ instances, crypto: now });
  assert.equal(r.failed.length, 2);
  assert.equal(r.rotated, 1);
  assert.ok(!JSON.stringify(r).includes('SECRET'));
  assert.equal(now.decrypt(instances._all[2].secrets.token, aad('m', 'i3', 'token')), 'SECRET-C');
});

test('conflit : un secret modifié pendant la rotation n’est pas écrasé', async () => {
  const { instances } = memoryRepos();
  await seed({ instances }, { id: 'i1', secrets: { token: 'ANCIEN' } });
  const real = instances.replaceSecret;
  instances.replaceSecret = async (id, f, exp, next) => { // l'utilisateur change le secret juste avant l'écriture
    instances._all[0].secrets.token = now.encrypt('NOUVEAU', aad('m', 'i1', 'token'));
    return real(id, f, exp, next);
  };
  const r = await rotateSecrets({ instances, crypto: now });
  assert.equal(r.conflicts, 1);
  assert.equal(now.decrypt(instances._all[0].secrets.token, aad('m', 'i1', 'token')), 'NOUVEAU');
});
