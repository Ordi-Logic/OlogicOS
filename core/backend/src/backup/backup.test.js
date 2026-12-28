import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWriteStream, createReadStream } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EJSON } from 'bson';
import { MongoClient, ObjectId, Binary, Int32, Double, Long } from 'mongodb';
import { writeArchive, readArchive, excludedByManifests } from './archive.js';
import { restoreArchive } from './restore.js';
import { ensureSecrets } from '../bootstrap/autoSecrets.js';
import { readRuntimeConfig, writeRuntimeConfig } from '../bootstrap/runtimeConfig.js';

const PASS = 'phrase de passe de test';
const hex = () => randomBytes(32).toString('hex');

/** Base en mémoire limitée aux appels utilisés par la sauvegarde. */
function fakeDb(initial = {}) {
  const cols = new Map();
  const add = (name, docs = [], indexes = [], options = {}) => cols.set(name, { docs: [...docs], indexes: [...indexes], options });
  for (const [n, c] of Object.entries(initial)) add(n, c.docs, c.indexes, c.options);
  return {
    cols,
    listCollections: () => ({ toArray: async () => [...cols].map(([name, c]) => ({ name, type: 'collection', options: c.options })) }),
    createCollection: async (name, options) => add(name, [], [], options),
    collection: (name) => ({
      indexes: async () => [{ v: 2, key: { _id: 1 }, name: '_id_' }, ...cols.get(name).indexes],
      find: () => (async function* docs() { yield* cols.get(name).docs; }()),
      countDocuments: async () => cols.get(name)?.docs.length ?? 0,
      drop: async () => { cols.delete(name); },
      insertMany: async (docs) => { if (!cols.has(name)) add(name); cols.get(name).docs.push(...docs); },
      createIndex: async (key, options) => { cols.get(name).indexes.push({ key, ...options }); },
    }),
  };
}

const SAMPLE = () => ({
  users: { docs: [{ _id: new ObjectId(), email: 'a@example.org', tokenVersion: new Int32(2), createdAt: new Date('2026-01-02T03:04:05Z') }], indexes: [{ v: 2, key: { email: 1 }, name: 'email_1', unique: true }] },
  mod_x_metrics: { docs: Array.from({ length: 1200 }, (_, i) => ({ _id: new ObjectId(), i: new Int32(i), ratio: new Double(1), big: Long.fromString('9007199254740993'), blob: new Binary(Buffer.from([0, 10, 255])), note: 'ligne 1\nligne 2' })) },
  refresh_tokens: { docs: [{ _id: new ObjectId() }] },
});

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'olbk-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'); const target = path.join(root, 'target');
  await mkdir(source); await mkdir(target);
  await writeFile(path.join(source, 'modules-lock.json'), '{"v":1}');
  const keys = { masterKey: hex(), masterKeyId: 'k2', oldKeys: `k1:${hex()}` };
  const file = path.join(root, 'a.olbk');
  const make = (db = fakeDb(SAMPLE())) => writeArchive({ db, dataDir: source, keys, passphrase: PASS, appVersion: '1.0.0', out: createWriteStream(file) });
  const restore = (db, o = {}) => restoreArchive({ file, passphrase: PASS, db, dataDir: target, currentKeys: { masterKey: hex() }, currentVersion: '1.0.0', env: {}, ...o });
  return { root, source, target, keys, file, make, restore };
}

test('aller-retour : documents, types, index, fichiers et clés ; sessions exclues', async (t) => {
  const s = await setup(t);
  const src = SAMPLE();
  await s.make(fakeDb(src));
  const current = { masterKey: hex() };
  writeRuntimeConfig({ dataDir: s.target, ...current, mongoUri: 'mongodb://u:p@db:27017', mongoDb: 'x' });
  const db = fakeDb({ users: { docs: [] } });
  const { counts } = await s.restore(db, { currentKeys: current });
  assert.deepEqual(counts, { mod_x_metrics: 1200, users: 1 });
  assert.equal(db.cols.has('refresh_tokens'), false);
  // Comparaison sérialisée : `bson` (ESM) et le pilote (CJS) ont des classes distinctes pour les mêmes valeurs.
  assert.equal(EJSON.stringify(db.cols.get('users').docs, { relaxed: false }), EJSON.stringify(src.users.docs, { relaxed: false }));
  assert.equal(db.cols.get('mod_x_metrics').docs.length, 1200);
  const m = db.cols.get('mod_x_metrics').docs[7];
  assert.equal(m.ratio._bsontype, 'Double');
  assert.equal(m.big.toString(), '9007199254740993');
  assert.deepEqual([...m.blob.buffer], [0, 10, 255]);
  assert.equal(m.note, 'ligne 1\nligne 2');
  assert.deepEqual(db.cols.get('users').indexes, [{ key: { email: 1 }, name: 'email_1', unique: true }]);
  assert.equal(await readFile(path.join(s.target, 'modules-lock.json'), 'utf8'), '{"v":1}');
  const secrets = ensureSecrets({ env: {}, dataDir: s.target });
  assert.equal(secrets.masterKey, s.keys.masterKey);
  assert.equal(secrets.masterKeyId, 'k2');
  assert.equal(secrets.oldKeys, s.keys.oldKeys);
  assert.equal(readRuntimeConfig({ dataDir: s.target, ...s.keys }).mongoUri, 'mongodb://u:p@db:27017');
});

test('archive chiffrée : ni secret ni document en clair', async (t) => {
  const s = await setup(t);
  await s.make();
  const raw = await readFile(s.file);
  for (const clear of [s.keys.masterKey, 'a@example.org']) assert.equal(raw.includes(clear), false);
});

test('mauvaise phrase, altération, troncature : refusées sans rien écrire', async (t) => {
  const s = await setup(t);
  await s.make();
  const good = await readFile(s.file);
  const db = fakeDb({ users: { docs: [] } });
  await assert.rejects(s.restore(db, { passphrase: 'une autre phrase de passe' }), { code: 'BAD_PASSPHRASE' });
  const flipped = Buffer.from(good); flipped[flipped.length - 1] ^= 1;
  await writeFile(s.file, flipped);
  await assert.rejects(s.restore(db), (e) => ['CORRUPT', 'BAD_PASSPHRASE'].includes(e.code));
  await writeFile(s.file, good.subarray(0, good.length - 40));
  await assert.rejects(s.restore(db), { code: 'TRUNCATED' });
  await writeFile(s.file, 'pas une archive, vraiment pas du tout');
  await assert.rejects(s.restore(db), { code: 'BAD_FORMAT' });
  assert.deepEqual([...db.cols.keys()], ['users']);
});

test('refus : base non vide, version plus récente, clé d’environnement différente, phrase trop courte', async (t) => {
  const s = await setup(t);
  await s.make();
  await assert.rejects(s.restore(fakeDb(SAMPLE())), { code: 'DATABASE_NOT_EMPTY' });
  await assert.rejects(s.restore(fakeDb(), { currentVersion: '0.9.0' }), { code: 'NEWER_VERSION' });
  await assert.rejects(s.restore(fakeDb(), { env: { MASTER_ENCRYPTION_KEY: hex() } }), { code: 'MASTER_KEY_CONFLICT' });
  await assert.rejects(writeArchive({ db: fakeDb(), dataDir: s.source, keys: s.keys, passphrase: 'court', out: createWriteStream(s.file) }), { code: 'WEAK_PASSPHRASE' });
});

test('échec pendant l’écriture : la base revient à vide', async (t) => {
  const s = await setup(t);
  await s.make();
  const db = fakeDb();
  const real = db.collection;
  db.collection = (name) => (name === 'users' ? { ...real(name), insertMany: async () => { throw Object.assign(new Error('boom'), { code: 11000 }); } } : real(name));
  await assert.rejects(s.restore(db), { code: 11000 });
  assert.equal(db.cols.size, 0);
});

const URI = process.env.TEST_MONGO_URI;
test('vrai MongoDB : aller-retour entre deux bases jetables', { skip: !URI && 'TEST_MONGO_URI absent' }, async (t) => {
  const s = await setup(t);
  const client = await new MongoClient(URI).connect();
  const names = [0, 1].map(() => `ologicos_test_${randomBytes(5).toString('hex')}`);
  t.after(async () => {
    for (const n of names) if (/^ologicos_test_[0-9a-f]{10}$/.test(n)) await client.db(n).dropDatabase();
    await client.close();
  });
  const [a, b] = names.map((n) => client.db(n));
  await a.createCollection('users', { validator: { $jsonSchema: { bsonType: 'object', required: ['email'] } } });
  await a.collection('users').createIndex({ email: 1 }, { unique: true });
  await a.collection('users').insertOne({ email: 'a@example.org', n: new Double(1), at: new Date(), blob: new Binary(Buffer.from('z')) });
  await a.collection('mod_x_metrics').createIndex({ ts: 1 }, { name: 'ts_ttl', expireAfterSeconds: 86400 });
  await a.collection('mod_x_metrics').insertMany(Array.from({ length: 1200 }, () => ({ ts: new Date() })));
  await s.make(a);
  assert.deepEqual((await readArchive(createReadStream(s.file), PASS)).counts, { mod_x_metrics: 1200, users: 1 });
  await s.restore(b);
  const read = (db) => db.collection('users').find({}, { promoteValues: false }).toArray();
  assert.deepEqual(await read(b), await read(a));
  assert.equal(await b.collection('mod_x_metrics').countDocuments(), 1200);
  const idx = async (db, c) => (await db.collection(c).indexes()).map(({ v, ...i }) => i);
  for (const c of ['users', 'mod_x_metrics']) assert.deepEqual(await idx(b, c), await idx(a, c));
  assert.deepEqual((await b.listCollections({ name: 'users' }).toArray())[0].options, (await a.listCollections({ name: 'users' }).toArray())[0].options);
});

test('collections déclarées `noBackup` par un manifeste : absentes de l\'archive', async (t) => {
  const s = await setup(t);
  const exclude = excludedByManifests([{ id: 'x', noBackup: ['metrics'] }, { id: 'y' }]);
  assert.deepEqual([...excludedByManifests([{ id: 'syslog-server', noBackup: ['messages'] }])], ['mod_syslog_server_messages']);
  await writeArchive({ db: fakeDb(SAMPLE()), dataDir: s.source, keys: s.keys, passphrase: PASS, appVersion: '1.0.0', out: createWriteStream(s.file), exclude });
  const { counts } = await readArchive(createReadStream(s.file), PASS);
  assert.deepEqual(counts, { users: 1 });
});
