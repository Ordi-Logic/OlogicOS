import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { exposureRoutes } from './routes.js';
import { createExposureService, createMemoryIntentStore, normalizeIntent } from './index.js';
import { detectNodeAddress } from './node-address.js';
import { needs } from '../test-module-paths.js';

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
  const c = mk([inst({ config: { port: 8080 } })]);
  await c.service.setIntent('web', 'i1', 'ui', { enabled: true });
  assert.equal((await c.service.list())[0].host, null); // signalée par le fournisseur, pas ignorée en silence
});

test('hostFrom node : adresse d\'écoute, sinon nœud d\'exécution ; la saisie manuelle prime', async () => {
  const registry = new Map([['web', { status: 'loaded', manifest: { id: 'web', exposes: [{ id: 'ui', protocol: 'http', portField: 'port', hostFrom: 'node', bindField: 'bind' }] } }]]);
  const instances = [
    { id: 'a', name: 'a', config: { port: 80, bind: '0.0.0.0' } },
    { id: 'b', name: 'b', config: { port: 80 }, satelliteId: 's1' },
    { id: 'c', name: 'c', config: { port: 80, bind: '10.0.0.9' } },
  ];
  const service = createExposureService({ registry, listInstances: async () => instances, store: createMemoryIntentStore(), nodeAddress: async (n) => (n === null ? '192.168.1.2' : `sat-${n}`) });
  assert.deepEqual((await service.catalog()).map((x) => x.host), ['192.168.1.2', 'sat-s1', '10.0.0.9']);
  await service.setIntent('web', 'a', 'ui', { enabled: true, host: 'manual.lan' });
  assert.equal((await service.list())[0].host, 'manual.lan');
});

test('instance répliquée : une adresse par nœud ; failover : nœud actif seul', async () => {
  const registry = new Map([['web', { status: 'loaded', manifest: { id: 'web', exposes: [{ id: 'ui', protocol: 'http', portField: 'port', hostFrom: 'node' }] } }]]);
  const placed = (id, mode, over = {}) => ({ id, name: id, config: { port: 80 }, satelliteId: null, placement: { mode, nodes: [null, 's1', 's2'] }, ...over });
  const instances = [placed('r', 'replicated'), placed('f', 'failover', { satelliteId: 's1' })];
  const addresses = { s1: '10.0.0.1' }; // s2 et le maître : adresse inconnue pour l'instant
  const service = createExposureService({ registry, listInstances: async () => instances, store: createMemoryIntentStore(), nodeAddress: async (n) => addresses[n] ?? null });
  const read = async () => (await service.catalog()).map((x) => [x.host, x.hosts, x.nodeCount]);
  assert.deepEqual(await read(), [['10.0.0.1', ['10.0.0.1'], 3], ['10.0.0.1', ['10.0.0.1'], 1]]);
  addresses.s2 = '10.0.0.2';
  assert.deepEqual((await read())[0], ['10.0.0.1', ['10.0.0.1', '10.0.0.2'], 3]);
  await service.setIntent('web', 'r', 'ui', { enabled: true, host: 'vip.lan' });
  const [x] = await service.list();
  assert.deepEqual([x.host, x.hosts, x.nodeCount], ['vip.lan', ['vip.lan'], 1]);
});

test('detectNodeAddress : variable prioritaire, rien en conteneur, ponts ignorés', () => {
  const v4 = (address) => [{ family: 'IPv4', address, netmask: '255.255.255.0', internal: false }];
  const interfaces = { docker0: v4('172.17.0.1'), eth0: v4('192.168.1.5') };
  assert.equal(detectNodeAddress({ interfaces, inContainer: false }), '192.168.1.5');
  assert.equal(detectNodeAddress({ interfaces, inContainer: true }), null);
  assert.equal(detectNodeAddress({ advertise: ' Box.Lan ', interfaces, inContainer: true }), 'box.lan');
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

test('adoptants réels : manifestes valides', needs('adguard-home', 'jellyfin', 'web-server'), async () => {
  const { readFile } = await import('node:fs/promises');
  const Ajv = (await import('ajv')).default;
  const read = async (p) => JSON.parse(await readFile(new URL(p, import.meta.url), 'utf8'));
  const v = new Ajv({ allErrors: true, strict: false }).compile(await read('../../../shared/schemas/module.schema.json'));
  for (const m of ['adguard-home', 'jellyfin', 'web-server']) assert.ok(v(await read(`../../../../modules-homelab/${m}/module.json`)), `${m} ${JSON.stringify(v.errors)}`);
});

test('interface du cœur : proposée si le port est connu, adresse amont obligatoire', async () => {
  assert.equal((await mk([]).service.catalog()).length, 0);
  const { service } = mk([], { corePort: 3000 });
  const [entry] = await service.catalog({ moduleId: 'core' });
  assert.deepEqual([entry.instanceId, entry.port, entry.host, entry.requested], ['ologicos', 3000, null, false]);
  await service.setIntent('core', 'ologicos', 'ui', { enabled: true });
  assert.equal((await service.list())[0].host, null);
  await service.setIntent('core', 'ologicos', 'ui', { enabled: true, host: '192.168.1.10' });
  const [x] = await service.list();
  assert.deepEqual([x.host, x.port, x.protocol, x.subdomain], ['192.168.1.10', 3000, 'http', 'ologicos']);
  await assert.rejects(service.setIntent('core', 'autre', 'ui', { enabled: true }), { code: 'NOT_FOUND' });
});

test('API : l\'exposition du cœur est réservée aux administrateurs', async () => {
  const { service: exposure } = mk([], { corePort: 3000 });
  const app = Fastify();
  app.decorate('requireRole', (...roles) => async (req, reply) => { if (!roles.includes(req.currentUser.role)) return reply.code(403).send({ error: 'forbidden' }); });
  app.addHook('onRequest', async (req) => { req.currentUser = { id: 'u1', role: req.headers['x-role'], allowedModules: '*' }; });
  await app.register(exposureRoutes, { exposure, service: { list: async () => [], get: async () => null } });
  const get = async (role) => (await app.inject({ url: '/api/exposure', headers: { 'x-role': role } })).json();
  const put = (role) => app.inject({ method: 'PUT', url: '/api/exposure/core/ologicos/ui', headers: { 'x-role': role }, payload: { enabled: true, host: '10.0.0.2' } });
  assert.deepEqual(await get('operator'), []);
  assert.equal((await put('operator')).statusCode, 404);
  assert.equal((await put('admin')).statusCode, 200);
  assert.equal((await get('admin'))[0].canManage, true);
  await app.close();
});
