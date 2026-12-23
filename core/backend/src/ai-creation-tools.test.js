// Outils MCP de création IA : report-builder (modèle) et custom-charts (tableau préconfiguré), + dispense d'instanceId du cœur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toTemplate, checkDeliveryIds } from '../../../modules-pro/report-builder/backend/ai-template.js';
import { createTemplate } from '../../../modules-pro/report-builder/backend/mcp.js';
import { buildChart, placeCharts, mapThresholds } from '../../../modules-pro/custom-charts/backend/layout.js';
import { createConfiguredDashboard } from '../../../modules-pro/custom-charts/backend/mcp.js';
import { semanticErrors } from './module-loader/index.js';
import { createToolRuntime } from './mcp/runtime.js';

const catalog = { modules: [{ moduleId: 'proxmox-ve', instances: [{ id: 'i1', name: 'pve', enabled: true, metrics: [
  { path: 'totals.cpu', collection: 'samples', unitHint: '%' }, { path: 'totals.mem', collection: 'samples', unitHint: '%' }] }] }] };
const ser = (p = 'totals.cpu') => ({ moduleId: 'proxmox-ve', instanceId: 'i1', metricPath: p });

test('toTemplate : mappage nominal, heure, période', () => {
  const r = toTemplate({ name: 'Bilan', timeRange: '30d', sections: [{ type: 'text-notes', title: 'Notes', config: { markdown: 'x' } }], schedule: { enabled: true, frequency: 'weekly', dayOfWeek: 1, time: '07:30' } });
  assert.equal(r.value.schedule.hour, 7); assert.equal(r.value.schedule.periodDays, 30); assert.equal(r.value.sections[0].id, 's1'); assert.equal(r.warnings.length, 1);
});

test('toTemplate : rejets (cron, type inconnu, markdown livré)', () => {
  const base = { name: 'n', sections: [{ type: 'text-notes', config: { markdown: '' } }] };
  assert.throws(() => toTemplate({ ...base, schedule: { cron: '0 7 * * 1' } }), { code: 'cron_unsupported' });
  assert.throws(() => toTemplate({ ...base, sections: [{ type: 'incident_summary' }] }), { code: 'invalid_input' });
  assert.throws(() => toTemplate({ ...base, format: 'markdown', delivery: { notify: ['a-b'] } }), { code: 'format_not_deliverable' });
});

test('checkDeliveryIds : id et catégorie vérifiés', () => {
  const opts = [{ id: 'smtp-1', category: 'email' }, { id: 'drive-1', category: 'storage' }];
  checkDeliveryIds({ storage: ['drive-1'], notify: [], email: { instanceId: 'smtp-1', to: [] } }, opts);
  assert.throws(() => checkDeliveryIds({ storage: ['smtp-1'], notify: [] }, opts), { code: 'unknown_integration' });
});

test('createTemplate : licence, échec de génération sans annuler la création', async () => {
  const saved = [];
  const ctx = { instance: { id: 'r1' }, events: { emit() {} }, integrations: { list: async () => [] }, license: { hasFeature: () => true },
    db: { forInstance: () => ({ collection: () => ({ insertOne: async (d) => saved.push(d), findOne: async () => null }) }) }, logger: { warn() {} }, mcp: { callTool: async () => ({ found: false }) } };
  const out = await createTemplate({ name: 'R', sections: [{ type: 'text-notes', config: { markdown: 'a' } }], generateNow: true }, ctx);
  assert.equal(saved.length, 1); assert.ok(out.templateId); assert.equal(out.generation.ok, false);
  await assert.rejects(createTemplate({ name: 'R', sections: [{ type: 'text-notes' }] }, { ...ctx, license: { hasFeature: () => false } }), { code: 'LICENSE_FEATURE_REQUIRED' });
});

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

test('manifeste : noInstance exige readOnly ou destructive ; approvalSecrets exige destructive', () => {
  const m = (tool) => ({ id: 'x', apiVersion: 1, instanceConfig: { schema: [] }, mcp: { tools: [{ name: 'x_a', description: 'd', handler: 'h', ...tool }] } });
  assert.equal(semanticErrors(m({ noInstance: true, destructive: true }), 'x').length, 0);
  assert.equal(semanticErrors(m({ noInstance: true, readOnly: true }), 'x').length, 0);
  assert.equal(semanticErrors(m({ noInstance: true }), 'x').length, 1);
  const inputSchema = { type: 'object', properties: { host: {}, password: {} } };
  const approvalSecrets = { fields: ['password'], bind: ['host'] };
  assert.equal(semanticErrors(m({ destructive: true, inputSchema, approvalSecrets }), 'x').length, 0);
  assert.equal(semanticErrors(m({ readOnly: true, inputSchema, approvalSecrets }), 'x').length, 1);
  assert.equal(semanticErrors(m({ destructive: true, inputSchema: { ...inputSchema, required: ['password'] }, approvalSecrets }), 'x').length, 1);
  assert.equal(semanticErrors(m({ destructive: true, inputSchema, approvalSecrets: { fields: ['nope'], bind: ['host'] } }), 'x').length, 1);
});

test('runtime : sans instanceId → unique instance visible ; plusieurs instances → instanceId requis', async () => {
  const mk = (singleton, ids) => {
    const registry = new Map([['x', { moduleId: 'x', status: 'loaded', manifest: { singleton, mcp: { tools: [{ name: 'x_get', description: 'd', handler: 'get', readOnly: true }] } }, ctx: {}, handlers: { mcp: { get: async (_a, c) => ({ id: c.instance.id }) } } }]]);
    const service = { list: async () => ids.map((id) => ({ id })), getDecrypted: async (id) => ({ id, moduleId: 'x', enabled: true }) };
    return createToolRuntime({ registry, service, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 2000 }, log: { error() {} } });
  };
  const p = { type: 'internal', name: 't', modules: ['*'] };
  for (const singleton of [true, false]) assert.deepEqual((await mk(singleton, ['only1']).callTool(p, 'x_get', {})).value, { id: 'only1' }, `singleton=${singleton}`);
  const several = await mk(false, ['i1', 'i2']).callTool(p, 'x_get', {});
  assert.equal(several.isError, true);
  assert.match(several.message, /instanceId/);
});

test('runtime : outil noInstance sans instanceId, handler appelé avec instance null', async () => {
  let seen;
  const registry = new Map([['x', { moduleId: 'x', status: 'loaded', manifest: { mcp: { tools: [{ name: 'x_make', description: 'd', handler: 'make', destructive: true, noInstance: true, inputSchema: { type: 'object', properties: { a: { type: 'string' } } } }] } }, ctx: {}, handlers: { mcp: { make: async (args, c) => { seen = { args, instance: c.instance }; return { ok: true }; } } } }]]);
  const rt = createToolRuntime({ registry, service: { getDecrypted: async () => { throw new Error('ne doit pas être appelé'); } }, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 2000 }, log: { error() {} } });
  const r = await rt.callTool({ type: 'internal', name: 't', modules: ['*'] }, 'x_make', { a: '1' });
  assert.equal(r.isError, false); assert.equal(seen.instance, null); assert.deepEqual(seen.args, { a: '1' });
});

test('runtime : outil noInstance, instanceId transmis seulement si l\'outil le déclare', async () => {
  const seen = {};
  const tool = (name, properties) => ({ name, description: 'd', handler: name, readOnly: true, noInstance: true, inputSchema: { type: 'object', properties, additionalProperties: false } });
  const handler = (name) => async (args, c) => { seen[name] = { args, instance: c.instance }; return { ok: true }; };
  const registry = new Map([['x', { moduleId: 'x', status: 'loaded', manifest: { mcp: { tools: [tool('x_plain', {}), tool('x_own', { instanceId: { type: 'string' } })] } }, ctx: {}, handlers: { mcp: { x_plain: handler('x_plain'), x_own: handler('x_own') } } }]]);
  const rt = createToolRuntime({ registry, service: { getDecrypted: async () => { throw new Error('ne doit pas être appelé'); }, list: async () => [{ id: 'i2', moduleId: 'x', name: 'Hôte Deux' }] }, repos: {}, bus: { emit() {} }, config: { mcpToolTimeoutMs: 2000 }, log: { error() {} } });
  const p = { type: 'internal', name: 't', modules: ['*'] };
  for (const name of ['x_plain', 'x_own']) assert.equal((await rt.callTool(p, name, { instanceId: 'i1' })).isError, false, name);
  assert.deepEqual(seen.x_plain, { args: {}, instance: null });
  assert.deepEqual(seen.x_own, { args: { instanceId: 'i1' }, instance: null });
  assert.equal((await rt.callTool(p, 'x_own', { instanceId: 'hote deux' })).isError, false);
  assert.deepEqual(seen.x_own.args, { instanceId: 'i2' });
  assert.equal((await rt.callTool(p, 'x_own', {})).isError, false);
  assert.deepEqual(seen.x_own.args, {});
});

test('ping_monitor_probe : cible en arguments, adresses locales/link-local refusées même via DNS', async () => {
  const { probeTarget } = await import('../../../modules-homelab/ping-monitor/backend/check.js');
  const lookup = (address) => ({ lookup: async () => [{ address, family: 4 }] });
  let seen = null;
  const ctx = { connectors: { rest: { request: async (o) => { seen = o; return { status: 204, ms: 7 }; } } } };
  assert.deepEqual(await probeTarget({ kind: 'https', host: 'nas.lan' }, ctx, lookup('192.168.1.5')), { kind: 'https', host: 'nas.lan', address: '192.168.1.5', ok: true, latencyMs: 7, httpStatus: 204 });
  assert.equal(seen.baseUrl, 'https://nas.lan');
  for (const ip of ['127.0.0.1', '169.254.169.254', '0.0.0.0']) assert.equal((await probeTarget({ kind: 'http', host: 'evil.lan' }, ctx, lookup(ip))).error, 'forbidden_target');
  assert.equal((await probeTarget({ host: 'x; rm -rf /' }, ctx)).error, 'invalid_target');
  assert.equal((await probeTarget({ host: 'nx.lan' }, ctx, { lookup: async () => { throw new Error('nx'); } })).error, 'dns_failed');
  assert.equal((await probeTarget({ kind: 'tcp', host: 'nas.lan' }, ctx, lookup('192.168.1.5'))).error, 'port_required');
});
