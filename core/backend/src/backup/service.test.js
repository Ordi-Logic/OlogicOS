import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, writeFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { createBackupService, createBackupState } from './service.js';
import { initDb } from '../config/db-init.js';
import { serviceFor } from '../storage/conformance.js';

const HOUR = 3_600_000;
const db = {
  listCollections: () => ({ toArray: async () => [{ name: 'users', type: 'collection', options: {} }] }),
  collection: () => ({ indexes: async () => [], find: () => (async function* docs() { yield { email: 'a@example.org' }; }()) }),
};

async function setup(t, over = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'olbk-svc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data'); const dest = path.join(root, 'dest');
  await mkdir(dataDir); await mkdir(dest);
  const conf = { enabled: true, destination: 'test:1', folder: 'sauvegardes', intervalHours: 24, retention: 2, ...over };
  const storage = serviceFor('local', { basePath: dest }, { policy: { operatorAccess: 'write', aiAccess: 'none' } });
  let doc = {}; const events = []; let clock = new Date('2026-03-01T00:00:00Z');
  const state = { get: async () => ({ ...doc }), set: async (p) => { doc = { ...doc, ...p }; } };
  const service = createBackupService({
    db, dataDir, storage, state, settings: { get: () => ({ backup: conf }), getBackupPassphrase: () => 'phrase de passe de test' },
    keys: () => ({ masterKey: randomBytes(32).toString('hex') }), appVersion: '1.0.0', bus: { emit: (e) => events.push(e) }, log: {}, now: () => clock,
  });
  return { service, dest, dataDir, events, conf, doc: () => doc, advance: (h) => { clock = new Date(clock.getTime() + h * HOUR); } };
}

test('envoi vérifié, rétention limitée aux archives, temporaire supprimé', async (t) => {
  const s = await setup(t);
  await mkdir(path.join(s.dest, 'sauvegardes'));
  await writeFile(path.join(s.dest, 'sauvegardes', 'notes.txt'), 'à garder');
  for (let i = 0; i < 4; i++) { await s.service.run(); s.advance(24); }
  assert.deepEqual((await readdir(path.join(s.dest, 'sauvegardes'))).sort(), ['notes.txt', 'ologicos-20260303-000000.olbk', 'ologicos-20260304-000000.olbk']);
  assert.deepEqual(await readdir(s.dataDir), []);
  assert.equal(s.doc().lastError, null);
  assert.equal(s.events.filter((e) => e.type === 'core.backup.completed').length, 4);
});

test('tick : due, puis attente de l’intervalle ; échec réessayé après 1 h et alerte d’ancienneté une fois par jour', async (t) => {
  const s = await setup(t);
  await s.service.tick();
  s.advance(1); await s.service.tick();
  assert.equal(s.events.length, 1);
  s.conf.destination = 'test:absent';
  s.advance(24); await s.service.tick();
  s.advance(0.5); await s.service.tick();
  assert.equal(s.events.filter((e) => e.type === 'core.backup.failed').length, 1);
  assert.equal(s.doc().lastError, 'NOT_FOUND');
  s.advance(30); await s.service.tick(); s.advance(1); await s.service.tick();
  assert.equal(s.events.filter((e) => e.type === 'core.backup.stale').length, 1);
});

test('désactivée ou non configurée : rien n’est envoyé', async (t) => {
  const s = await setup(t, { enabled: false, destination: '' });
  await s.service.tick();
  assert.equal(s.events.length, 0);
  await assert.rejects(s.service.run(), { code: 'NOT_CONFIGURED' });
});

test('téléchargement : flux chiffré, temporaire supprimé après lecture', async (t) => {
  const s = await setup(t);
  const { stream, size, name } = await s.service.download('autre phrase de passe');
  let n = 0; for await (const c of stream) n += c.length;
  assert.equal(n, size);
  assert.match(name, /^ologicos-\d{8}-\d{6}\.olbk$/);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await readdir(s.dataDir), []);
});

const URI = process.env.TEST_MONGO_URI;
test('vrai MongoDB : l’état est accepté par le validateur de system_settings', { skip: !URI && 'TEST_MONGO_URI absent' }, async (t) => {
  const client = await new MongoClient(URI).connect();
  const name = `ologicos_test_${randomBytes(5).toString('hex')}`;
  t.after(async () => { if (/^ologicos_test_[0-9a-f]{10}$/.test(name)) await client.db(name).dropDatabase(); await client.close(); });
  await initDb(client.db(name), {});
  const state = createBackupState(client.db(name));
  await state.set({ lastAttemptAt: new Date() });
  await state.set({ lastError: null });
  assert.equal((await state.get()).lastError, null);
});

test('stop() attend la sauvegarde en cours (la base se ferme ensuite)', async (t) => {
  const s = await setup(t);
  let finished = false;
  const run = s.service.run().then(() => { finished = true; });
  await s.service.stop();
  assert.equal(s.doc().lastError, null);
  assert.ok(s.doc().lastSuccessAt, 'résultat déjà écrit au retour de stop()');
  await run;
  assert.equal(finished, true);
});
