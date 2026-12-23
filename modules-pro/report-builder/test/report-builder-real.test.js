// Parcours HTTP réel de report-builder (loader + vrai Mongo, base jetable `ologicos_test_*`). Ignoré sans TEST_MONGO_URI.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { buildServer } from '../../../core/backend/src/server.js';
import { loadConfig } from '../../../core/backend/src/config/env.js';

const URI = process.env.TEST_MONGO_URI;
const opts = { skip: URI ? false : 'TEST_MONGO_URI non défini' };
const DB = `ologicos_test_${randomBytes(5).toString('hex')}`;
const ADMIN = { email: 'admin@real.io', password: 'correct-horse-battery' };
let raw; let app; let token;
const H = () => ({ authorization: `Bearer ${token}` });
const U = (id, p = '') => `/api/modules/report-builder/instances/${id}${p}`;

before(async () => {
  if (!URI) return;
  raw = await new MongoClient(URI, { serverSelectionTimeoutMS: 5000 }).connect();
  const config = loadConfig({ MONGO_URI: URI, MONGO_DB: DB, JWT_SECRET: 'j'.repeat(40), MASTER_ENCRYPTION_KEY: 'ab'.repeat(32), LOG_LEVEL: 'silent', ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, SCHEDULER_ENABLED: 'false' });
  app = await buildServer({ withDb: true, config });
  token = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: ADMIN })).json().accessToken;
});
after(async () => {
  if (!URI) return;
  assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/);
  await app?.close();
  await raw.db(DB).dropDatabase();
  await raw.close();
});

test('bibliothèque → génération dégradée → archive → document → exports → suppression', opts, async () => {
  // Singleton : l'instance est semée au démarrage ; une seconde est refusée.
  const insts = (await app.inject({ url: '/api/instances?moduleId=report-builder', headers: H() })).json();
  const id = (Array.isArray(insts) ? insts : insts.items).find((i) => i.moduleId === 'report-builder').id;
  const second = await app.inject({ method: 'POST', url: '/api/instances', headers: H(), payload: { moduleId: 'report-builder', name: 'Bis', config: {} } });
  assert.equal(second.statusCode, 409);

  const presets = (await app.inject({ url: U(id, '/presets'), headers: H() })).json();
  assert.equal(presets.length, 5);
  const cloned = await app.inject({ method: 'POST', url: U(id, `/presets/${presets[1].presetId}/clone`), headers: H() });
  assert.equal(cloned.statusCode, 201, cloned.body);
  const tid = cloned.json().id;
  assert.equal((await app.inject({ url: U(id, '/templates'), headers: H() })).json().length, 1);
  assert.equal((await app.inject({ method: 'POST', url: U(id, '/templates'), headers: H(), payload: { name: 'x', sections: [] } })).statusCode, 400);
  assert.equal((await app.inject({ url: U('000000000000000000000000', '/templates'), headers: H() })).statusCode, 404);

  const gen = await app.inject({ method: 'POST', url: U(id, `/templates/${tid}/generate`), headers: H(), payload: { periodDays: 7, lang: 'fr' } });
  assert.equal(gen.statusCode, 200, gen.body);
  assert.equal(gen.json().status, 'degraded'); // aucun module source configuré : blocs « indisponibles », rapport archivé
  const aid = gen.json().id;

  const list = (await app.inject({ url: U(id, '/archives'), headers: H() })).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].resolvedData, undefined, 'la liste est allégée');
  const doc = (await app.inject({ url: U(id, `/archives/${aid}/document?lang=en`), headers: H() })).json();
  assert.ok(doc.blocks.some((b) => b.kind === 'unavailable' && /unavailable/.test(b.message)));

  const pdf = await app.inject({ url: U(id, `/archives/${aid}/export/pdf`), headers: H() });
  assert.equal(pdf.statusCode, 200);
  assert.match(pdf.headers['content-type'], /application\/pdf/);
  assert.match(pdf.headers['content-disposition'], /^attachment; filename="[a-z0-9-]+\.pdf"$/);
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-');
  const html = await app.inject({ url: U(id, `/archives/${aid}/export/html`), headers: H() });
  assert.match(html.body, /<!DOCTYPE html>/);
  const md = await app.inject({ url: U(id, `/archives/${aid}/export/md`), headers: H() });
  assert.match(md.body, /^# /);
  assert.equal((await app.inject({ url: U(id, `/archives/${aid}/export/docx`), headers: H() })).statusCode, 400);

  const noAuth = await app.inject({ url: U(id, `/archives/${aid}/export/pdf`) });
  assert.equal(noAuth.statusCode, 401);

  // Immuable : aucune route de modification d'archive.
  assert.equal((await app.inject({ method: 'PUT', url: U(id, `/archives/${aid}`), headers: H(), payload: {} })).statusCode, 404);
  const prev = await app.inject({ method: 'POST', url: U(id, '/preview'), headers: H(), payload: { template: { ...cloned.json(), id: undefined, updatedAt: undefined, createdAt: undefined, createdBy: undefined, instanceId: undefined }, periodDays: 1 } });
  assert.equal(prev.statusCode, 200, prev.body);
  assert.equal((await app.inject({ url: U(id, '/archives'), headers: H() })).json().length, 1, "l'aperçu n'archive rien");

  assert.equal((await app.inject({ method: 'DELETE', url: U(id, `/archives/${aid}`), headers: H() })).statusCode, 200);
  assert.equal((await app.inject({ url: U(id, `/archives/${aid}`), headers: H() })).statusCode, 404);
});
