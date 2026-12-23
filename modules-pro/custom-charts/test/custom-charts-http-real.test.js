// Parcours HTTP réel de custom-charts (loader + vrai Mongo, base jetable `ologicos_test_*`). Ignoré sans TEST_MONGO_URI.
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

test('créer un tableau, appliquer un modèle, sauvegarder, relire, interroger', opts, async () => {
  const created = await app.inject({ method: 'POST', url: '/api/instances', headers: H(), payload: { moduleId: 'custom-charts', name: 'Rack', config: { refreshSec: 30, defaultRange: '6h' } } });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().id;
  const board = { cols: 2, probes: [], charts: [{ id: 'c1', title: { fr: 'Puissance', en: 'Power' }, gridSpan: 2, height: 'normal', chartType: 'line', stacked: false, smooth: true, fill: 'null',
    series: [{ id: 's1', label: 'W', moduleId: 'custom-charts', instanceId: id, metricPath: 'probe:p1', aggregation: 'avg', color: 'series-1', yAxisId: 'left', unit: 'W', multiplier: 1, offset: 0 }] }] };
  const put = await app.inject({ method: 'PUT', url: `/api/modules/custom-charts/instances/${id}/board`, headers: H(), payload: board });
  assert.equal(put.statusCode, 200, put.body);
  const got = await app.inject({ url: `/api/modules/custom-charts/instances/${id}/board`, headers: H() });
  assert.equal(got.json().board.charts.length, 1);
  const q = await app.inject({ method: 'POST', url: `/api/modules/custom-charts/instances/${id}/query`, headers: H(), payload: { range: '1h' } });
  assert.equal(q.statusCode, 200, q.body);
  const tpl = await app.inject({ url: '/api/modules/custom-charts/templates', headers: H() });
  assert.equal(tpl.statusCode, 200, tpl.body);
  const cat = await app.inject({ url: '/api/modules/custom-charts/catalog', headers: H() });
  assert.equal(cat.statusCode, 200, cat.body);
});
