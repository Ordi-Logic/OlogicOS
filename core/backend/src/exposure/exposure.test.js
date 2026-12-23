import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExposureService, createMemoryIntentStore, normalizeIntent } from './index.js';

const manifest = { id: 'web', exposes: [{ id: 'ui', protocol: 'http', portField: 'port', hostField: 'host', subdomain: 'web', healthPath: '/health' }] };
const mk = (instances, extra = {}) => {
  const events = [];
  const registry = new Map([['web', { status: 'loaded', manifest }], ['plain', { status: 'loaded', manifest: { id: 'plain' } }], ['bad', { status: 'error', manifest }]]);
  const service = createExposureService({ registry, listInstances: async ({ moduleId }) => (moduleId === 'web' ? instances : []), store: createMemoryIntentStore(), bus: { emit: (e) => events.push(e) }, ...extra });
  return { service, events };
};
const inst = (over = {}) => ({ id: 'i1', name: 'Web 1', enabled: true, config: { host: 'Srv.Lan', port: 8080, password: 'secret-value' }, ...over });

test('rien n\'est exposé par défaut (opt-in)', async () => {
  const { service } = mk([inst()]);
  assert.deepEqual(await service.list(), []);
  const cat = await service.catalog();
  assert.equal(cat.length, 1);
  assert.equal(cat[0].requested, false);
  assert.equal(cat[0].host, 'srv.lan');
  assert.equal(cat[0].port, 8080);
});

test('activation : entrée complète, sans config ni secret, événement émis', async () => {
  const { service, events } = mk([inst()]);
  await service.setIntent('web', 'i1', 'ui', { enabled: true, subdomain: 'App', middlewares: ['auth@file'] });
  const [x] = await service.list();
  assert.equal(x.subdomain, 'app');
  assert.deepEqual(x.middlewares, ['auth@file']);
  assert.equal(x.healthPath, '/health');
  assert.ok(!JSON.stringify(x).includes('secret-value'));
  assert.equal(events[0].type, 'core.exposure.changed');
});

test('instance désactivée, hôte ou port inconnus : non listée', async () => {
  const a = mk([inst({ enabled: false })]);
  await a.service.setIntent('web', 'i1', 'ui', { enabled: true });
  assert.deepEqual(await a.service.list(), []);
  const b = mk([inst({ config: { host: 'h' } })]);
  await b.service.setIntent('web', 'i1', 'ui', { enabled: true });
  assert.deepEqual(await b.service.list(), []);
});

test('exposition inconnue ou module en erreur : NOT_FOUND', async () => {
  const { service } = mk([inst()]);
  await assert.rejects(service.setIntent('web', 'i1', 'nope', { enabled: true }), { code: 'NOT_FOUND' });
  await assert.rejects(service.setIntent('bad', 'i1', 'ui', { enabled: true }), { code: 'NOT_FOUND' });
});

test('validation stricte des entrées', () => {
  assert.throws(() => normalizeIntent({ subdomain: 'a.b' }), { code: 'INVALID' });
  assert.throws(() => normalizeIntent({ subdomain: '-x' }), { code: 'INVALID' });
  assert.throws(() => normalizeIntent({ middlewares: ['a b'] }), { code: 'INVALID' });
  assert.throws(() => normalizeIntent({ middlewares: 'x' }), { code: 'INVALID' });
  assert.equal(normalizeIntent({}).enabled, false);
});

test('suppression d\'instance : intentions purgées + événement', async () => {
  const { service, events } = mk([inst()]);
  await service.setIntent('web', 'i1', 'ui', { enabled: true });
  await service.removeInstance('web', 'i1');
  assert.deepEqual(await service.list(), []);
  assert.equal(events.at(-1).payload.removed, true);
});

test('manifestes réels : `exposes` valide contre le schéma', async () => {
  const { readFile } = await import('node:fs/promises');
  const Ajv = (await import('ajv')).default;
  const schema = JSON.parse(await readFile(new URL('../../../shared/schemas/module.schema.json', import.meta.url), 'utf8'));
  const v = new Ajv({ allErrors: true, strict: false }).compile(schema);
  const base = JSON.parse(await readFile(new URL('../../../../modules/_template/module.json', import.meta.url), 'utf8'));
  assert.ok(v({ ...base, exposes: [{ id: 'ui', protocol: 'http', port: 80 }] }), JSON.stringify(v.errors));
  assert.ok(!v({ ...base, exposes: [{ id: 'ui', protocol: 'ftp', port: 80 }] }));
  assert.ok(!v({ ...base, exposes: [{ id: 'ui', protocol: 'http' }] }));
});

test('urlField : hôte, port et protocole déduits de l\'URL, sans identifiants', async () => {
  const registry = new Map([['web', { status: 'loaded', manifest: { id: 'web', exposes: [{ id: 'ui', protocol: 'http', urlField: 'baseUrl' }] } }]]);
  const service = createExposureService({ registry, listInstances: async () => [{ id: 'i1', name: 'n', config: { baseUrl: 'https://u:pw@Box.lan/path' } }], store: createMemoryIntentStore() });
  await service.setIntent('web', 'i1', 'ui', { enabled: true });
  const [x] = await service.list();
  assert.deepEqual([x.protocol, x.host, x.port], ['https', 'box.lan', 443]);
  assert.ok(!JSON.stringify(x).includes('pw'));
});

test('adoptants réels : manifestes valides', async () => {
  const { readFile } = await import('node:fs/promises');
  const Ajv = (await import('ajv')).default;
  const read = async (p) => JSON.parse(await readFile(new URL(p, import.meta.url), 'utf8'));
  const v = new Ajv({ allErrors: true, strict: false }).compile(await read('../../../shared/schemas/module.schema.json'));
  for (const m of ['adguard-home', 'jellyfin']) assert.ok(v(await read(`../../../../modules-homelab/${m}/module.json`)), `${m} ${JSON.stringify(v.errors)}`);
});
