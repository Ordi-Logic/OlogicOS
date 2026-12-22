// Fédération de bases : liste sans secret, résolution backend seulement, modules non déclarants ignorés.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDbFederation } from './db-federation.js';

const pg = { moduleId: 'pg', status: 'loaded', manifest: { federation: { database: { engine: 'postgres', hostKey: 'host', portKey: 'port', usernameKey: 'username', passwordKey: 'password', sslModeKey: 'sslMode' } } } };
const mongo = { moduleId: 'mg', status: 'loaded', manifest: { federation: { database: { engine: 'mongodb', uriKey: 'uri', tlsKey: 'tls' } } } };
const other = { moduleId: 'other', status: 'loaded', manifest: {} };
const insts = {
  pg: [{ id: 'p1', moduleId: 'pg', name: 'PG', config: { host: 'db', port: 5433, username: 'u', password: 'secret-pw', sslMode: 'require' } }, { id: 'p2', moduleId: 'pg', name: 'off', enabled: false, config: { host: 'x', username: 'u' } }],
  mg: [{ id: 'm1', moduleId: 'mg', name: 'MG', config: { uri: 'mongodb://u:secret-uri@h:27017', tls: true } }],
  other: [{ id: 'o1', moduleId: 'other', name: 'O', config: { host: 'h', username: 'u', password: 'x' } }],
};
const all = Object.values(insts).flat();
const fed = createDbFederation({
  registry: new Map([['pg', pg], ['mg', mongo], ['other', other]]),
  listInstances: async ({ moduleId }) => insts[moduleId] ?? [],
  getInstanceAny: async (id) => { const i = all.find((x) => x.id === id); if (!i) throw Object.assign(new Error('x'), { statusCode: 404 }); return i; },
});

test('list : seules les instances actives des modules déclarants, sans aucun secret', async () => {
  const l = await fed.list();
  assert.deepEqual(l.map((d) => d.sourceInstanceId).sort(), ['m1', 'p1']);
  assert.ok(!JSON.stringify(l).includes('secret'));
  assert.deepEqual((await fed.list({ engine: 'mongodb' })).map((d) => d.sourceInstanceId), ['m1']);
});

test('resolve : identifiants pour un module déclarant, refus sinon', async () => {
  assert.deepEqual(await fed.resolve('p1'), { engine: 'postgres', name: 'PG', host: 'db', port: 5433, username: 'u', password: 'secret-pw', sslMode: 'require' });
  assert.equal((await fed.resolve('m1')).uri, 'mongodb://u:secret-uri@h:27017');
  await assert.rejects(() => fed.resolve('o1'), (e) => e.statusCode === 404);
});

test('mysql et mssql : liste sans secret, résolution avec ports par défaut', async () => {
  const my = { moduleId: 'my', status: 'loaded', manifest: { federation: { database: { engine: 'mysql', hostKey: 'host', portKey: 'port', usernameKey: 'username', passwordKey: 'password', sslKey: 'sslEnabled', ignoreSslErrorsKey: 'ignoreSslErrors' } } } };
  const ms = { moduleId: 'ms', status: 'loaded', manifest: { federation: { database: { engine: 'mssql', hostKey: 'host', portKey: 'port', instanceKey: 'sqlInstance', usernameKey: 'username', passwordKey: 'password', encryptKey: 'encrypt', trustCertKey: 'trustServerCertificate' } } } };
  const data = {
    my: [{ id: 'y1', moduleId: 'my', name: 'MY', config: { host: 'h', username: 'u', password: 'secret-my', sslEnabled: true, ignoreSslErrors: false } }],
    ms: [{ id: 's1', moduleId: 'ms', name: 'MS', config: { host: 'h2', username: 'sa', password: 'secret-ms', sqlInstance: 'SQLEXPRESS', trustServerCertificate: true } }],
  };
  const f = createDbFederation({ registry: new Map([['my', my], ['ms', ms]]), listInstances: async ({ moduleId }) => data[moduleId] ?? [], getInstanceAny: async (id) => Object.values(data).flat().find((x) => x.id === id) });
  const l = await f.list();
  assert.deepEqual(l.map((d) => [d.engine, d.port]), [['mysql', 3306], ['mssql', 1433]]);
  assert.ok(!JSON.stringify(l).includes('secret'));
  assert.deepEqual(await f.resolve('y1'), { engine: 'mysql', name: 'MY', host: 'h', port: 3306, username: 'u', password: 'secret-my', sslEnabled: true, ignoreSslErrors: false });
  const r = await f.resolve('s1');
  assert.equal(r.instanceName, 'SQLEXPRESS'); assert.equal(r.trustServerCertificate, true); assert.equal(r.encrypt, true);
});
