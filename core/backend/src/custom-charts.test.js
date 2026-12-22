// Module custom-charts : logique pure (chemins, validation, alignement, sondes, modèles) + service cœur ctx.metrics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePath, flattenNumeric, toExpr } from '../../../modules-pro/custom-charts/backend/paths.js';
import { validateBoard, validateProbe, validateQuery } from '../../../modules-pro/custom-charts/backend/validate.js';
import { gridOf, align, fillLinear, statsOf, transform, buildPipeline } from '../../../modules-pro/custom-charts/backend/query.js';
import { handleEvent, rebuildIndex, readPath, toNumber } from '../../../modules-pro/custom-charts/backend/probes.js';
import { unitHint } from '../../../modules-pro/custom-charts/backend/catalog.js';
import { TEMPLATES, resolveTemplate } from '../../../modules-pro/custom-charts/backend/templates.js';
import { canReadFor } from '../../../modules-pro/custom-charts/backend/routes.js';
import { createMetrics, assertSafePipeline } from './module-loader/metrics.js';

test('parsePath : chemins valides et rejet des injections', () => {
  assert.deepEqual(parsePath('totals.cpu'), [{ field: 'totals' }, { field: 'cpu' }]);
  assert.deepEqual(parsePath('nodes[pve-1].cpu'), [{ field: 'nodes', key: 'pve-1' }, { field: 'cpu' }]);
  for (const bad of ['', 'a..b', '$where', 'a.__proto__', 'constructor.x', 'a[', 'a[x]', 'a[b]c', '../x', 'a.', '.a', 'x'.repeat(130)]) assert.throws(() => parsePath(bad), { code: 'invalid_path' }, bad);
});

test('flattenNumeric : feuilles numériques, tableaux à clé de dimension', () => {
  const f = flattenNumeric({ _id: 1, instanceId: 'i', ts: new Date(), cpu: 3, ok: true, s: 'x', totals: { a: 2 }, nodes: [{ name: 'pve1', cpu: 5, status: 'on' }, { cpu: 9 }], gw: [{ name: 'WAN', rttMs: 4 }] });
  assert.deepEqual(f, { cpu: 3, 'totals.a': 2, 'nodes[pve1].cpu': 5, 'gw[WAN].rttMs': 4 });
});

test('toExpr : expression par AST, sans interpolation', () => {
  const e = JSON.stringify(toExpr('nodes[pve1].cpu'));
  assert.ok(e.includes('$getField') && e.includes('"pve1"'));
  assert.throws(() => toExpr('a[$ne]'), { code: 'invalid_path' });
});

test('validateBoard : bornes, clés inconnues, défauts', () => {
  const s = { moduleId: 'proxmox-ve', instanceId: 'i1', metricPath: 'totals.cpu' };
  const b = validateBoard({ cols: 3, charts: [{ title: 'T', gridSpan: 2, series: [s] }] });
  assert.equal(b.charts[0].series[0].yAxisId, 'left');
  assert.equal(b.charts[0].title.en, 'T');
  assert.throws(() => validateBoard({ cols: 5 }), { code: 'invalid_input' });
  assert.throws(() => validateBoard({ charts: Array(7).fill({ title: 'x', series: [s] }) }), { code: 'invalid_input' });
  assert.throws(() => validateBoard({ charts: [{ title: 'x', series: Array(7).fill(s) }] }), { code: 'invalid_input' });
  assert.throws(() => validateBoard({ charts: [{ title: 'x', series: [{ ...s, extra: 1 }] }] }), { code: 'invalid_input' });
  assert.throws(() => validateBoard({ charts: [{ title: 'x', series: [{ ...s, color: '#fff' }] }] }), { code: 'invalid_input' });
  assert.throws(() => validateBoard({ charts: [{ title: 'x', series: [{ ...s, multiplier: Infinity }] }] }), { code: 'invalid_input' });
  assert.throws(() => validateBoard({ charts: [{ title: 'x', series: [{ ...s, metricPath: 'a.__proto__' }] }] }), { code: 'invalid_path' });
  assert.equal(validateBoard({ cols: 1, charts: [{ title: 'x', gridSpan: 2, series: [s] }] }).charts[0].gridSpan, 1);
});

test('validateProbe / validateQuery', () => {
  const p = { id: 'p1', label: 'W', eventName: 'home-assistant.entity_changed', jsonPath: 'payload.state', filter: { path: 'payload.entityId', equals: 'sensor.rack_watts' } };
  assert.equal(validateProbe(p).minIntervalSec, 10);
  assert.throws(() => validateProbe({ ...p, jsonPath: 'payload.__proto__.x' }), { code: 'invalid_path' });
  assert.throws(() => validateProbe({ ...p, eventName: 'Bad Name' }), { code: 'invalid_input' });
  assert.equal(validateQuery({}).range, '1h');
  assert.throws(() => validateQuery({ range: '99y' }));
});

test('grille, alignement, interpolation, stats, transformation', () => {
  const g = gridOf(0, 300_000, 60_000);
  assert.equal(g.n, 5);
  const pts = align([{ _id: new Date(60_000), v: 2 }, { _id: new Date(240_000), v: 8 }], g, 60_000);
  assert.deepEqual(pts, [null, 2, null, null, 8]);
  assert.deepEqual(fillLinear(pts, 5), [null, 2, 4, 6, 8]);
  assert.deepEqual(fillLinear(pts, 1), pts);
  assert.deepEqual(statsOf([null, 2, 4]), { min: 2, max: 4, avg: 3, last: 4, count: 2 });
  assert.deepEqual(transform([1000, null], 0.001, 1), [2, null]);
  const p = buildPipeline({ metricPath: 'totals.cpu', aggregation: 'last', instanceId: 'i1' }, { timeField: 'ts', from: 0, to: 1, bucketMs: 300_000 });
  assert.ok(p.some((st) => st.$sort) && JSON.stringify(p).includes('"binSize":5'));
});

test('sondes : payload HA en chaîne, filtre, rate-limit, rejet NaN', async () => {
  const rows = [];
  const board = { cols: 2, charts: [], probes: [{ id: 'p1', label: 'W', eventName: 'home-assistant.entity_changed', jsonPath: 'payload.state', filter: { path: 'payload.entityId', equals: 'sensor.w' }, minIntervalSec: 10 }] };
  const ctx = { moduleId: 'custom-charts', db: {
    collection: () => ({ find: () => ({ toArray: async () => [{ instanceId: 'b1', key: 'board', value: board }] }) }),
    forInstance: (id) => ({ collection: () => ({ insertOne: async (d) => rows.push({ id, ...d }) }) }),
  } };
  await rebuildIndex(ctx);
  const ev = (state, entityId = 'sensor.w') => ({ type: 'home-assistant.entity_changed', moduleId: 'home-assistant', payload: { state, entityId } });
  assert.equal(await handleEvent(ctx, ev('123.4'), 1_000_000), 1);
  assert.equal(rows[0].v, 123.4);
  assert.equal(await handleEvent(ctx, ev('130'), 1_005_000), 0); // < 10 s
  assert.equal(await handleEvent(ctx, ev('unavailable'), 1_100_000), 0);
  assert.equal(await handleEvent(ctx, ev('50', 'sensor.other'), 1_200_000), 0);
  assert.equal(await handleEvent(ctx, ev('131'), 1_300_000), 1);
  assert.equal(readPath({ a: { b: [{ c: 1 }] } }, 'a.b[0].c'), 1);
  assert.equal(readPath({}, '__proto__.x'), undefined);
  assert.equal(toNumber(true), null);
});

test('unitHint générique', () => {
  assert.equal(unitHint('nodes[a].memPct'), '%');
  assert.equal(unitHint('gw[WAN].rttMs'), 'ms');
  assert.equal(unitHint('watts'), 'W');
  assert.equal(unitHint('inlet'), '°C');
  assert.equal(unitHint('rxBps'), 'B/s');
});

test('modèles : résolus contre le catalogue, indisponibles sinon', () => {
  const catalog = { modules: [{ moduleId: 'opnsense', instances: [{ id: 'o1', name: 'fw', metrics: [{ path: 'rxBps', collection: 'samples' }, { path: 'txBps', collection: 'samples' }] }] }] };
  const bw = resolveTemplate(TEMPLATES.find((t) => t.id === 'bandwidth'), catalog);
  assert.equal(bw.available, true);
  assert.equal(bw.board.charts[0].series[0].multiplier, 0.000008);
  validateBoard(bw.board);
  assert.equal(resolveTemplate(TEMPLATES.find((t) => t.id === 'energy-thermal'), catalog).available, false);
  assert.equal(resolveTemplate(TEMPLATES.find((t) => t.id === 'bandwidth'), catalog, () => false).available, false);
});

test('RBAC allowedModules', () => {
  assert.equal(canReadFor({ allowedModules: '*' })('x'), true);
  assert.equal(canReadFor({ allowedModules: ['a'] })('b'), false);
  assert.equal(canReadFor({ allowedModules: ['a'] })('custom-charts'), true);
});

test('ctx.metrics : collections déclarées seulement, étapes interdites refusées', async () => {
  const calls = [];
  const db = { collection: (n) => ({ aggregate: (p, o) => { calls.push([n, o]); return { toArray: async () => [] }; }, find: () => ({}), countDocuments: async () => 0, distinct: async () => [] }) };
  const registry = new Map([['m-a', { status: 'loaded', manifest: { collections: [{ name: 'samples', timeField: 'ts' }] } }], ['m-b', { status: 'error', manifest: { collections: [{ name: 'samples' }] } }]]);
  const m = createMetrics({ db, registry, listInstances: async () => [{ id: 1, name: 'x' }] });
  assert.deepEqual((await m.listSources()).map((s) => s.moduleId), ['m-a']);
  assert.throws(() => m.collection('m-a', 'secrets'), { code: 'unknown_collection' });
  assert.throws(() => m.collection('m-b', 'samples'), { code: 'unknown_collection' });
  assert.throws(() => m.collection('zzz', 'samples'), { code: 'unknown_collection' });
  const c = m.collection('m-a', 'samples');
  c.aggregate([{ $match: {} }]);
  assert.equal(calls[0][0], 'mod_m_a_samples');
  assert.equal(calls[0][1].maxTimeMS, 5000);
  for (const st of ['$out', '$merge', '$lookup', '$unionWith']) assert.throws(() => c.aggregate([{ [st]: 'x' }]), { code: 'forbidden_stage' });
  assert.throws(() => assertSafePipeline([{ $match: { $expr: { $function: {} } } }]), { code: 'forbidden_stage' });
});

// ── Séries « base de données » ──────────────────────────────────────────────────────────────────────
import { bucketRows, validateDb } from '../../../modules-pro/custom-charts/backend/dbSource.js';

test('séries base de données : validation (module BD obligatoire, requête typée, pas de metricPath)', () => {
  const db = { database: 'app', query: { mode: 'table', schema: 'public', name: 'mesures' }, timeField: 'ts', valueField: 'temp' };
  const board = validateBoard({ charts: [{ title: 'T', series: [{ moduleId: 'postgres-manager', instanceId: 'pg1', db }] }] });
  const s = board.charts[0].series[0];
  assert.equal(s.metricPath, 'db:query'); assert.deepEqual(s.db.query, { mode: 'table', schema: 'public', name: 'mesures', whereFilters: [] });
  assert.throws(() => validateBoard({ charts: [{ title: 'T', series: [{ moduleId: 'proxmox', instanceId: 'x', db }] }] }), { code: 'invalid_input' });
  assert.throws(() => validateBoard({ charts: [{ title: 'T', series: [{ moduleId: 'postgres-manager', instanceId: 'pg1', metricPath: 'totals.cpu' }] }] }), { code: 'invalid_input' });
  assert.throws(() => validateDb('postgres-manager', { ...db, query: { mode: 'sql', sql: 'DELETE FROM t' } }), { code: 'invalid_input' });
  assert.throws(() => validateDb('postgres-manager', { ...db, query: { mode: 'find', collection: 'c' } }), { code: 'invalid_input' }, 'mode find réservé à MongoDB');
  assert.throws(() => validateDb('mongodb-manager', { database: 'a', timeField: 't', query: { mode: 'aggregate', collection: 'c', aggregationPipeline: [{ $out: 'x' }] } }), { code: 'invalid_input' });
  assert.throws(() => validateDb('postgres-manager', { ...db, extra: 1 }), { code: 'invalid_input' });
});

test('séries base de données : lignes → points alignés (avg, sum, last, comptage), hors fenêtre ignoré', () => {
  const grid = gridOf(0, 180_000, 60_000);
  const rows = [
    { ts: new Date(10_000).toISOString(), v: 10 }, { ts: new Date(20_000), v: 20 },
    { ts: new Date(70_000).toISOString(), v: '5' }, { ts: new Date(80_000).toISOString(), v: null },
    { ts: new Date(500_000).toISOString(), v: 99 }, { ts: 'pas une date', v: 1 },
  ];
  const f = { timeField: 'ts', valueField: 'v' };
  assert.deepEqual(bucketRows(rows, f, 'avg', grid, 60_000, 180_000), [15, 5, null]);
  assert.deepEqual(bucketRows(rows, f, 'sum', grid, 60_000, 180_000), [30, 5, null]);
  assert.deepEqual(bucketRows(rows, f, 'last', grid, 60_000, 180_000), [20, 5, null]);
  assert.deepEqual(bucketRows(rows, f, 'max', grid, 60_000, 180_000), [20, 5, null]);
  assert.deepEqual(bucketRows(rows, { timeField: 'ts' }, 'avg', grid, 60_000, 180_000), [2, 2, null], 'sans champ valeur : nombre de lignes par intervalle');
  assert.deepEqual(bucketRows([{ ts: 30, v: 7 }], f, 'avg', gridOf(0, 60_000, 60_000), 60_000, 60_000), [7], 'nombre < 1e11 = secondes epoch');
});
