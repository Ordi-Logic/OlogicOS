// Agrégation temporelle contre un VRAI MongoDB (ignoré sans TEST_MONGO_URI). Base jetable « ologicos_test_<aléa> » uniquement.
//   TEST_MONGO_URI=mongodb://hôte:27017 node --test src/custom-charts-real.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { createMetrics } from './module-loader/metrics.js';
import { runQuery } from '../../../modules-pro/custom-charts/backend/query.js';
import { buildCatalog, invalidateCatalog } from '../../../modules-pro/custom-charts/backend/catalog.js';

const URI = process.env.TEST_MONGO_URI;
const opts = { skip: URI ? false : 'TEST_MONGO_URI non défini' };
const DB = `ologicos_test_${randomBytes(5).toString('hex')}`;
let client; let db;
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

before(async () => {
  if (!URI) return;
  assert.match(DB, /^ologicos_test_[0-9a-f]{10}$/);
  client = await new MongoClient(URI, { serverSelectionTimeoutMS: 5000 }).connect();
  db = client.db(DB);
  const px = []; const oob = [];
  for (let i = 0; i < 10; i++) { // 1 échantillon / 30 s sur 5 min
    const ts = new Date(T0 + i * 30_000);
    px.push({ instanceId: 'px1', ts, totals: { cpu: i }, nodes: [{ name: 'pve1', cpu: 10 + i }, { name: 'pve2', cpu: 50 }] });
    if (i < 4 || i > 7) oob.push({ instanceId: 'oob1', ts, watts: 100 * (i + 1), inlet: 20 });
  }
  await db.collection('mod_proxmox_ve_samples').insertMany(px);
  await db.collection('mod_server_oob_samples').insertMany(oob);
});
after(async () => { if (db) await db.dropDatabase(); await client?.close(); });

const registry = new Map([
  ['proxmox-ve', { status: 'loaded', manifest: { collections: [{ name: 'samples', timeField: 'ts' }] } }],
  ['server-oob', { status: 'loaded', manifest: { collections: [{ name: 'samples', timeField: 'ts' }] } }],
]);
const ctxOf = () => ({ moduleId: 'custom-charts', metrics: createMetrics({ db, registry, listInstances: async ({ moduleId }) => [{ id: moduleId === 'proxmox-ve' ? 'px1' : 'oob1', name: moduleId }] }) });
const S = (o) => ({ id: 's', moduleId: 'proxmox-ve', instanceId: 'px1', metricPath: 'totals.cpu', aggregation: 'avg', multiplier: 1, offset: 0, ...o });

test('time-bucketing : avg/max/last par minute, tableau à clé, multiplicateur', opts, async () => {
  const board = { charts: [{ id: 'c', fill: 'null', series: [
    S({ id: 'avg' }), S({ id: 'max', aggregation: 'max' }), S({ id: 'last', aggregation: 'last' }),
    S({ id: 'node', metricPath: 'nodes[pve1].cpu', multiplier: 2, offset: 1 }),
  ] }] };
  const r = await runQuery(ctxOf(), board, { range: '15m', now: T0 + 5 * 60_000 });
  const by = Object.fromEntries(r.charts[0].series.map((s) => [s.id, s]));
  const first = r.times.findIndex((t) => t === T0);
  assert.equal(r.bucketMs, 60_000);
  assert.deepEqual(by.avg.points.slice(first, first + 3), [0.5, 2.5, 4.5]);
  assert.deepEqual(by.max.points.slice(first, first + 2), [1, 3]);
  assert.deepEqual(by.last.points.slice(first, first + 2), [1, 3]);
  assert.deepEqual(by.node.points.slice(first, first + 2), [(10.5) * 2 + 1, (12.5) * 2 + 1]);
  assert.equal(by.avg.points[0], null);
  assert.equal(r.partial, true); // la fenêtre 15 min démarre avant les données
});

test('trou de données : null ou interpolation linéaire, séries hétérogènes alignées', opts, async () => {
  const mk = (fill) => ({ charts: [{ id: 'c', fill, series: [S({ id: 'w', moduleId: 'server-oob', instanceId: 'oob1', metricPath: 'watts' }), S({ id: 'cpu' })] }] });
  const nul = await runQuery(ctxOf(), mk('null'), { range: '15m', now: T0 + 5 * 60_000 });
  const lin = await runQuery(ctxOf(), mk('linear'), { range: '15m', now: T0 + 5 * 60_000 });
  const i = nul.times.findIndex((t) => t === T0);
  const w = (r) => r.charts[0].series[0].points.slice(i, i + 5);
  assert.equal(w(nul)[2], null); // minutes 2-3 sans échantillon watts (i = 4..7)
  assert.notEqual(w(lin)[2], null);
  assert.equal(nul.charts[0].series[1].points.length, nul.charts[0].series[0].points.length);
});

test('catalogue réel : chemins, tableaux, dernière valeur', opts, async () => {
  invalidateCatalog();
  const c = await buildCatalog({ ...ctxOf(), db: { collection: () => ({ find: () => ({ toArray: async () => [] }) }) } }, { force: true });
  const px = c.modules.find((m) => m.moduleId === 'proxmox-ve').instances[0].metrics.map((m) => m.path);
  assert.ok(px.includes('totals.cpu') && px.includes('nodes[pve1].cpu') && px.includes('nodes[pve2].cpu'));
  assert.equal(c.modules.find((m) => m.moduleId === 'proxmox-ve').instances[0].metrics.find((m) => m.path === 'totals.cpu').last, 9);
});

test('source inconnue ou interdite : erreur par série, pas d\'exception', opts, async () => {
  const board = { charts: [{ id: 'c', series: [S({ id: 'x', moduleId: 'nope' }), S({ id: 'y' })] }] };
  const r = await runQuery(ctxOf(), board, { range: '1h', now: T0, canRead: (m) => m !== 'proxmox-ve' });
  assert.equal(r.charts[0].series[0].error, 'unknown_source');
  assert.equal(r.charts[0].series[1].error, 'forbidden');
});
