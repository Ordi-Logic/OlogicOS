// Hub d'intégrations contre un vrai MongoDB (GridFS multi-buckets, base secondaire, index d'unicité du défaut).
// Bases jetables `ologicos_test_*` uniquement. Ignoré sans TEST_MONGO_URI.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { createCrypto } from './crypto/index.js';
import { createIntegrations } from './integrations/index.js';
import { buildServer } from './server.js';
import { loadConfig } from './config/env.js';

const URI = process.env.TEST_MONGO_URI;
const opts = { skip: URI ? false : 'TEST_MONGO_URI non défini' };
const rnd = () => `ologicos_test_${randomBytes(5).toString('hex')}`;
const DB = rnd(); const DB2 = rnd(); const DB3 = rnd();
let raw;
const crypto = createCrypto({ masterKey: 'e'.repeat(64) });

before(async () => { if (URI) raw = await new MongoClient(URI, { serverSelectionTimeoutMS: 5000 }).connect(); });
after(async () => {
  if (!URI) return;
  for (const d of [DB, DB2, DB3]) { assert.match(d, /^ologicos_test_[0-9a-f]{10}$/); await raw.db(d).dropDatabase(); }
  await raw.close();
});

test('GridFS : deux buckets distincts sur la base principale + un bucket sur une base secondaire (mongoUri)', opts, async () => {
  const hub = createIntegrations({ db: raw.db(DB), crypto, connectors: { rest: {} }, bus: { emit() {} }, log: {} });
  await hub.ready();
  const svc = hub.service;
  const reports = await svc.create({ name: 'GridFS — Rapports PDF', driver: 'gridfs', config: { bucketName: 'ologicos_reports' } });
  const exportsI = await svc.create({ name: 'GridFS — Exports SQL', driver: 'gridfs', config: { bucketName: 'ologicos_exports' } });
  const remote = await svc.create({ name: 'GridFS — Cluster dédié', driver: 'gridfs', config: { bucketName: 'fs', mongoUri: URI, dbName: DB2 } });
  assert.equal(reports.isDefault, true);
  assert.equal(remote.config.mongoUri, '********');
  const s = svc.facadeFor('report-builder').storage;
  const a = await s.upload({ instanceId: reports.id, path: '2026/12', filename: 'r.pdf', bufferOrStream: Buffer.from('PDF-DATA'), contentType: 'application/pdf', metadata: { template: 'mensuel' } });
  await s.upload({ instanceId: exportsI.id, path: 'sql', filename: 'dump.sql', bufferOrStream: Buffer.from('SELECT 1') });
  await s.upload({ instanceId: remote.id, path: 'cfg', filename: 'c.json', bufferOrStream: Buffer.from('{}') });
  // isolation par instance / bucket
  assert.deepEqual((await s.list({ instanceId: reports.id })).map((f) => f.path), ['2026/12/r.pdf']);
  assert.deepEqual((await s.list({ instanceId: exportsI.id })).map((f) => f.path), ['sql/dump.sql']);
  assert.deepEqual((await s.list({ instanceId: exportsI.id, prefix: 'sql/d' })).map((f) => f.name), ['dump.sql']);
  assert.deepEqual((await s.list({ instanceId: remote.id })).map((f) => f.path), ['cfg/c.json']);
  assert.ok((await raw.db(DB2).collection('fs.files').countDocuments()) === 1); // vraiment écrit dans la base secondaire
  assert.equal(await raw.db(DB).collection('fs.files').countDocuments(), 0);
  // download par id et par chemin ; un id d'une autre instance est introuvable
  assert.equal(String(await (await s.download({ instanceId: reports.id, fileIdOrPath: a.id })).buffer()), 'PDF-DATA');
  assert.equal(String(await (await s.download({ instanceId: reports.id, fileIdOrPath: '2026/12/r.pdf' })).buffer()), 'PDF-DATA');
  await assert.rejects(s.download({ instanceId: exportsI.id, fileIdOrPath: a.id }), { code: 'NOT_FOUND' });
  await assert.rejects(s.upload({ instanceId: reports.id, path: '../x', filename: 'a', bufferOrStream: Buffer.from('x') }), { code: 'INVALID_INPUT' });
  // test 1 clic + suppression
  const t = await svc.test(reports.id); assert.equal(t.ok, true);
  assert.equal((await s.list({ instanceId: reports.id })).length, 1); // sonde supprimée
  await s.delete({ instanceId: reports.id, fileIdOrPath: a.id });
  assert.equal((await s.list({ instanceId: reports.id })).length, 0);
  // secret chiffré en base
  const doc = await raw.db(DB).collection('system_integrations').findOne({ _id: remote.id });
  assert.ok(!JSON.stringify(doc).includes(URI)); assert.equal(doc.secrets.mongoUri.v, 'k1');
  await svc.closeAll();
});

test('Mongo : un seul défaut par catégorie garanti par l\'index, serveur complet avec vraie base', opts, async () => {
  const config = loadConfig({ MONGO_URI: URI, MONGO_DB: DB3, JWT_SECRET: 'j'.repeat(40), MASTER_ENCRYPTION_KEY: 'ab'.repeat(32), LOG_LEVEL: 'silent', ADMIN_EMAIL: 'admin@real.io', ADMIN_PASSWORD: 'correct-horse-battery', SCHEDULER_ENABLED: 'false' });
  const app = await buildServer({ withDb: true, config });
  try {
    const token = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@real.io', password: 'correct-horse-battery' } })).json().accessToken;
    const call = (method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    const a = (await call('POST', '/api/system/integrations', { name: 'A', driver: 'discord', config: { webhookUrl: 'https://discord.com/api/webhooks/1/x' } })).json();
    const b = (await call('POST', '/api/system/integrations', { name: 'B', driver: 'slack', config: { webhookUrl: 'https://hooks.slack.com/services/x' }, isDefault: true })).json();
    assert.equal(b.isDefault, true);
    const list = (await call('GET', '/api/system/integrations')).json();
    assert.deepEqual(list.filter((i) => i.isDefault).map((i) => i.id), [b.id]);
    assert.equal((await call('POST', '/api/system/integrations', { name: 'A', driver: 'discord', config: { webhookUrl: 'https://discord.com/api/webhooks/1/y' } })).statusCode, 409);
    assert.equal((await call('DELETE', `/api/system/integrations/${b.id}`)).statusCode, 204);
    assert.equal((await call('GET', '/api/system/integrations')).json().find((i) => i.id === a.id).isDefault, true); // promotion
  } finally { await app.close(); }
});
