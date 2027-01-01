// Invariant §2.3 : un secret stocké n'est jamais réutilisé si la cible (hôte, URL, port) change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInstancesService } from './service.js';
import { createCrypto, MASK } from '../crypto/index.js';
import { memoryRepos } from '../test-helpers.js';

const schema = [
  { key: 'host', type: 'string', required: true },
  { key: 'port', type: 'number', default: 443 },
  { key: 'baseUrl', type: 'url' },
  { key: 'label', type: 'string' },
  { key: 'apiKey', type: 'string' },
  { key: 'apiSecret', type: 'secret', required: true },
  { key: 'token', type: 'secret' },
];
async function setup() {
  const manifest = { id: 'demo', instanceConfig: { schema } };
  const service = createInstancesService({
    instances: memoryRepos().instances,
    crypto: createCrypto({ masterKey: Buffer.alloc(32, 1).toString('hex') }),
    registry: new Map([['demo', { status: 'loaded', manifest }]]),
  });
  const { id } = await service.create('demo', { name: 'fw', config: { host: '10.0.0.1', baseUrl: 'https://fw.lan/api', apiSecret: 's3', token: 't1' } });
  return { service, id };
}

for (const [label, change] of [['hôte', { host: '203.0.113.9' }], ['port', { port: 8443 }], ['URL', { baseUrl: 'https://evil.example/api' }]]) {
  test(`changement de ${label} avec secrets masqués : refusé, rien n'est écrit`, async () => {
    const { service, id } = await setup();
    const before = await service.getDecrypted(id);
    for (const secrets of [{ apiSecret: MASK, token: MASK }, {}, { apiSecret: 'nouveau' }]) {
      await assert.rejects(service.update(id, { config: { ...change, ...secrets } }), (e) => e.statusCode === 400 && e.details.some((d) => /ressaisir/.test(d)));
    }
    assert.deepEqual((await service.getDecrypted(id)).config, before.config);
  });
}

test('changement de cible avec secrets ressaisis ou effacés : accepté', async () => {
  const { service, id } = await setup();
  await service.update(id, { config: { host: '10.0.0.2', apiSecret: 'neuf', token: null } });
  const { config } = await service.getDecrypted(id);
  assert.equal(config.host, '10.0.0.2');
  assert.equal(config.apiSecret, 'neuf');
  assert.equal(config.token, undefined);
});

test('même cible renvoyée par le formulaire, ou champ hors cible modifié : secrets conservés', async () => {
  const { service, id } = await setup();
  await service.update(id, { config: { host: '10.0.0.1', port: 443, baseUrl: 'https://fw.lan/api', label: 'salle', apiSecret: MASK, token: MASK } });
  await service.update(id, { name: 'fw2', enabled: false });
  assert.equal((await service.getDecrypted(id)).config.apiSecret, 's3');
});

test('URL : seul un changement d\'origine compte, pas le chemin', async () => {
  const { service, id } = await setup();
  await service.update(id, { config: { baseUrl: 'https://fw.lan/api/v2' } });
  assert.equal((await service.getDecrypted(id)).config.token, 't1');
});

test('nom pris par une requête concurrente : 409 et non 500 ; un hook de suppression en échec ne fait pas échouer la suppression', async () => {
  const store = new Map(); let n = 0;
  const instances = { newId: () => `i${++n}`, findById: async (id) => store.get(String(id)) ?? null, findByName: async () => null, list: async () => [...store.values()],
    insert: async (d) => { if ([...store.values()].some((x) => x.name === d.name)) throw Object.assign(new Error('E11000'), { code: 11000 }); store.set(String(d._id), d); },
    update: async () => { throw Object.assign(new Error('E11000'), { code: 11000 }); }, delete: async (id) => store.delete(String(id)) };
  const registry = new Map([['demo', { moduleId: 'demo', status: 'loaded', manifest: { id: 'demo', instanceConfig: { schema: [] } } }]]);
  const logged = [];
  const svc = createInstancesService({ instances, crypto: {}, registry, hooks: { removed: async () => { throw new Error('purge'); } }, log: { error: (o) => logged.push(o) } });
  const a = await svc.create('demo', { name: 'a', config: {} });
  await assert.rejects(svc.create('demo', { name: 'a', config: {} }), (e) => e.statusCode === 409);
  await assert.rejects(svc.update(a.id, { name: 'b' }), (e) => e.statusCode === 409);
  assert.equal((await svc.remove(a.id)).ok, true);
  assert.equal(logged.length, 1);
});
