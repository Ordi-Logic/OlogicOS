import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServiceGateway } from './service-gateway.js';
import { enc, dec } from './wire.js';

const PG = { id: 'pg-manager', permissions: [], federation: { database: { engine: 'postgres', hostKey: 'host', portKey: 'port', usernameKey: 'user', passwordKey: 'pass' } } };
const WS = { id: 'web-server', permissions: ['databases:resolve'], satellite: { databaseRefs: ['dataDatabases', 'apiDatabase'] } };
const mk = (id, moduleId, satelliteId, config) => ({ id, moduleId, name: id, enabled: true, satelliteId, config });
const all = [
  mk('db1', 'pg-manager', null, { host: 'h1', user: 'u', pass: 'secret1' }),
  mk('db2', 'pg-manager', null, { host: 'h2', user: 'u', pass: 'secret2' }),
  mk('db3', 'pg-manager', null, { host: 'h3', user: 'u', pass: 'secret3' }),
  mk('s1', 'web-server', 'sat-1', { dataDatabases: JSON.stringify([{ alias: 'a', dbInstanceId: 'db1' }]), apiDatabase: JSON.stringify({ dbInstanceId: 'db2' }) }),
  mk('s2', 'web-server', 'sat-2', { dataDatabases: JSON.stringify([{ alias: 'a', dbInstanceId: 'db3' }]) }),
  mk('s3', 'web-server', null, { dataDatabases: JSON.stringify([{ alias: 'a', dbInstanceId: 'db3' }]) }),
];
const registry = new Map([['pg-manager', { moduleId: 'pg-manager', status: 'loaded', manifest: PG }], ['web-server', { moduleId: 'web-server', status: 'loaded', manifest: WS }]]);
const gw = (hosted = ['web-server']) => createServiceGateway({
  registry, toolRuntime: null, hostedModules: async () => new Set(hosted), owns: async () => true,
  listInstances: async ({ moduleId } = {}) => all.filter((i) => !moduleId || i.moduleId === moduleId),
  getInstanceAny: async (id) => all.find((i) => i.id === id),
});
const call = (g, sat, op, args, moduleId = 'web-server') => g.handle(sat, { service: 'databases', op, moduleId, args: enc(args) });

test('satellite : list ne rend que les bases référencées par les instances de CE satellite, sans secret', async () => {
  const g = gw();
  const r = await call(g, 'sat-1', 'list', {});
  assert.equal(r.ok, true);
  assert.deepEqual(dec(r.value).map((d) => d.sourceInstanceId).sort(), ['db1', 'db2']);
  assert.ok(!JSON.stringify(dec(r.value)).includes('secret'));
  assert.deepEqual(dec((await call(g, 'sat-2', 'list', {})).value).map((d) => d.sourceInstanceId), ['db3']);
});

test('satellite : resolve refusé hors des bases référencées (FORBIDDEN, sans révéler l\'existence)', async () => {
  const g = gw();
  const ok = await call(g, 'sat-1', 'resolve', { id: 'db1' });
  assert.equal(dec(ok.value).password, 'secret1');
  for (const id of ['db3', 'nope', '']) assert.deepEqual(await call(g, 'sat-1', 'resolve', { id }), { ok: false, code: 'FORBIDDEN' }, id);
});

test('satellite : module non hébergé, sans permission ou sans databaseRefs = rien', async () => {
  assert.deepEqual(await call(gw([]), 'sat-1', 'list', {}), { ok: false, code: 'FORBIDDEN' });
  const g = gw(['pg-manager']);
  assert.deepEqual(await call(g, 'sat-1', 'list', {}, 'pg-manager'), { ok: false, code: 'FORBIDDEN' });
  WS.satellite.databaseRefs = [];
  try { assert.deepEqual(dec((await call(gw(), 'sat-1', 'list', {})).value), []); } finally { WS.satellite.databaseRefs = ['dataDatabases', 'apiDatabase']; }
});
