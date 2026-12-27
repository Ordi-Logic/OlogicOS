// Certificats gérés par un module : droits, propagation aux instances liées, visibilité.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCrypto } from '../crypto/index.js';
import { createInstancesService } from '../instances/service.js';
import { memoryRepos } from '../test-helpers.js';
import { createMemoryVaultRepo } from './repo.js';
import { createVaultService } from './vaultService.js';

const crypto = createCrypto({ masterKey: 'c'.repeat(64) });
const admin = { _id: 'u-admin', email: 'admin@t', role: 'admin' };
const manifest = {
  id: 'web',
  instanceConfig: {
    schema: [{ key: 'certificatePem', type: 'string' }, { key: 'privateKeyPem', type: 'secret', encrypted: true }],
    credentialSlots: [{ id: 'tls', label: { fr: 'TLS', en: 'TLS' }, accepts: [{ type: 'certificate', map: { certificatePem: 'certificatePem', privateKeyPem: 'privateKeyPem' } }] }],
  },
};
const cert = (n) => ({ label: `cert ${n}`, certificatePem: `CERT-${n}`, privateKeyPem: `KEY-${n}`, expiresAt: '2030-01-01T00:00:00Z', ownerId: 'u-admin' });

async function setup() {
  const repos = memoryRepos();
  const rotated = [];
  const vault = createVaultService({ repo: createMemoryVaultRepo(), crypto, instances: repos.instances, registry: new Map([['web', { status: 'loaded', manifest }]]), hooks: { rotated: (l) => rotated.push(...l) } });
  const service = createInstancesService({ instances: repos.instances, crypto, registry: new Map([['web', { status: 'loaded', manifest }]]), vault });
  return { vault, service, rotated };
}

test('renouvellement : instances liées mises à jour, consommateurs prévenus, suppression refusée tant que liée', async () => {
  const { vault, service, rotated } = await setup();
  const seen = [];
  vault.onManagedChange((e) => seen.push(e.id));
  const { id } = await vault.publishManaged('certificates', cert(1));
  const inst = await service.create('web', { name: 'site', config: {}, vaultBindings: { tls: id } }, admin);
  await vault.publishManaged('certificates', { ...cert(2), id });
  const run = await service.getDecrypted(inst.id, 'web');
  assert.equal(run.config.certificatePem, 'CERT-2');
  assert.equal(run.config.privateKeyPem, 'KEY-2');
  assert.equal(rotated.length, 1);
  assert.deepEqual(seen, [id, id]);
  await assert.rejects(vault.removeManaged('certificates', id), (e) => e.code === 'CREDENTIAL_IN_USE');
});

test('un module ne touche que ses entrées ; les consommateurs ne voient que les entrées gérées et partagées', async () => {
  const { vault } = await setup();
  const manual = await vault.create(admin, { type: 'certificate', label: 'manuel', secretPayload: { certificatePem: 'C', privateKeyPem: 'K' }, visibility: 'shared' });
  const priv = await vault.publishManaged('certificates', { ...cert(3), visibility: 'private' });
  const shared = await vault.publishManaged('certificates', cert(4));
  for (const id of [manual.id, priv.id]) await assert.rejects(vault.resolveManaged(id), (e) => e.statusCode === 404);
  for (const [mod, id] of [['certificates', manual.id], ['autre', shared.id]]) {
    await assert.rejects(vault.publishManaged(mod, { ...cert(5), id }), (e) => e.statusCode === 404);
    await assert.rejects(vault.removeManaged(mod, id), (e) => e.statusCode === 404);
  }
  assert.deepEqual((await vault.listManaged()).map((c) => c.id), [shared.id]);
  assert.equal((await vault.resolveManaged(shared.id)).privateKeyPem, 'KEY-4');
  await vault.removeManaged('certificates', shared.id);
  assert.deepEqual(await vault.listManaged(), []);
});
