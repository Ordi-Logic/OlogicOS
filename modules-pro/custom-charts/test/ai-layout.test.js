// Outils MCP de création IA : tableau préconfiguré.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChart, placeCharts, mapThresholds } from '../backend/layout.js';
import { createConfiguredDashboard } from '../backend/mcp.js';

const catalog = { modules: [{ moduleId: 'proxmox-ve', instances: [{ id: 'i1', name: 'pve', enabled: true, metrics: [
  { path: 'totals.cpu', collection: 'samples', unitHint: '%' }, { path: 'totals.mem', collection: 'samples', unitHint: '%' }] }] }] };
const ser = (p = 'totals.cpu') => ({ moduleId: 'proxmox-ve', instanceId: 'i1', metricPath: p });

test('layout : seuils, types, grille', () => {
  const w = [];
  assert.deepEqual(mapThresholds({ warning: 70, critical: 90 }, w, 'c'), { thresholdValue: 90, thresholdColor: 'danger' }); assert.equal(w.length, 1);
  assert.throws(() => buildChart({ title: 't', chartType: 'pie', series: [ser()] }, { id: 'a', catalog, cols: 2 }), { code: 'unsupported_chart_type' });
  assert.throws(() => buildChart({ title: 't', series: [ser('nope')] }, { id: 'a', catalog, cols: 2 }), { code: 'unknown_metric' });
  const mk = (id, extra = {}) => buildChart({ title: id, series: [ser()], ...extra }, { id, catalog, cols: 2 });
  const placed = placeCharts([mk('a'), mk('b'), mk('c')], [], 2);
  assert.deepEqual(placed.map((c) => c.gridSpan), [1, 1, 2]); // dernier seul en bout de ligne → pleine largeur
  assert.equal(mk('s', { chartType: 'stat' }).chart.chartType, 'stat-sparkline');
  // à la suite d'un tableau existant : 1 graphique déjà posé → le nouveau complète la ligne
  assert.deepEqual(placeCharts([mk('d')], [{ gridSpan: 1 }], 2).map((c) => c.gridSpan), [1]);
});

const dashCtx = (failSave) => {
  const calls = { created: 0, removed: [], deleted: 0 };
  return { calls, ctx: {
    moduleId: 'custom-charts', events: { emit() {} }, logger: { warn() {} },
    instances: { create: async ({ name }) => { calls.created++; return { id: 'new1', name }; }, remove: async (id) => { calls.removed.push(id); } },
    metrics: { listSources: async () => [{ moduleId: 'proxmox-ve', instances: [{ id: 'i1', name: 'pve' }], collections: [{ name: 'samples' }] }, { moduleId: 'custom-charts', instances: [] , collections: [] }] },
    db: { forInstance: () => ({ collection: () => ({ updateOne: async () => { if (failSave) throw Object.assign(new Error('boom'), { code: 'DB' }); }, deleteMany: async () => { calls.deleted++; } }) }), collection: () => ({ find: () => ({ toArray: async () => [] }) }) },
  } };
};

test('createConfiguredDashboard : validation avant création (aucune instance si métrique inconnue)', async () => {
  const { ctx, calls } = dashCtx(false);
  ctx.metrics.collection = () => ({ timeField: 'ts', find: () => ({ toArray: async () => [{ totals: { cpu: 3 }, ts: new Date() }] }) });
  await assert.rejects(createConfiguredDashboard({ name: 'D', charts: [{ title: 'x', series: [ser('zzz')] }] }, ctx), { code: 'unknown_metric' });
  assert.equal(calls.created, 0);
});

test('createConfiguredDashboard : rollback si la sauvegarde échoue', async () => {
  const { ctx, calls } = dashCtx(true);
  ctx.metrics.collection = () => ({ timeField: 'ts', find: () => ({ toArray: async () => [{ totals: { cpu: 3 }, ts: new Date() }] }) });
  await assert.rejects(createConfiguredDashboard({ name: 'D', charts: [{ title: 'x', series: [ser()] }] }, ctx));
  assert.equal(calls.created, 1); assert.deepEqual(calls.removed, ['new1']);
});
