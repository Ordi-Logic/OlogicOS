import { buildCatalog, catalogHas, invalidateCatalog } from './catalog.js';
import { allBoards, loadBoard, saveBoard, deleteBoard } from './store.js';
import { validateChart, MAX_CHARTS, MAX_SERIES, CHART_TYPES, RANGES } from './validate.js';
import { buildChart, placeCharts } from './layout.js';
import { runQuery } from './query.js';
import { rebuildIndex } from './probes.js';

const fail = (code) => Object.assign(new Error(code), { code });
const MAX_POINTS = 120;
const decimate = (pts) => { if (pts.length <= MAX_POINTS) return pts; const k = pts.length / MAX_POINTS; return Array.from({ length: MAX_POINTS }, (_, i) => pts[Math.floor(i * k)]); };
const summary = (r, includePoints) => ({
  from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString(), bucketSeconds: r.bucketMs / 1000, partialData: r.partial,
  charts: r.charts.map((c) => ({ id: c.id, series: c.series.map((s) => ({ id: s.id, ...s.stats, ...(s.error ? { error: s.error } : {}), ...(includePoints ? { points: decimate(s.points) } : {}) })) })),
});

export async function listBoards(_args, ctx) {
  const names = new Map((await ctx.metrics.listSources()).filter((s) => s.moduleId === ctx.moduleId).flatMap((s) => s.instances.map((i) => [i.id, i.name])));
  return (await allBoards(ctx)).map(({ instanceId, board }) => ({
    instanceId, name: names.get(instanceId) ?? null, cols: board.cols,
    charts: board.charts.map((c) => ({ id: c.id, title: c.title, chartType: c.chartType, series: c.series.map((s) => ({ label: s.label, moduleId: s.moduleId, instanceId: s.instanceId, metricPath: s.metricPath, unit: s.unit, yAxisId: s.yAxisId })) })),
    probes: board.probes.map((p) => ({ id: p.id, label: p.label, eventName: p.eventName })),
  }));
}

export async function getBoardData({ timeRange = '1h', includePoints = false }, ctx) {
  const board = await loadBoard(ctx, ctx.instance.id);
  return summary(await runQuery(ctx, board, { range: timeRange, boardInstanceId: ctx.instance.id }), includePoints);
}

export async function createOrAddChart({ title, chartType = 'line', timeRange = '6h', series }, ctx) {
  const board = await loadBoard(ctx, ctx.instance.id);
  if (board.charts.length >= MAX_CHARTS) throw fail('too_many_charts');
  const catalog = await buildCatalog(ctx);
  for (const s of series) if (!s.db && !catalogHas(catalog, s)) throw fail('unknown_metric');
  const id = `ai${Date.now().toString(36)}`;
  const chart = validateChart({
    id, title: { fr: title, en: title }, chartType, gridSpan: 1, height: 'normal',
    series: series.map((s, i) => ({ ...s, label: s.label ?? s.metricPath, color: `series-${(i % 6) + 1}`, ...(s.collection || s.db ? {} : { collection: catalog.modules.find((m) => m.moduleId === s.moduleId)?.instances.find((x) => x.id === String(s.instanceId))?.metrics.find((x) => x.path === s.metricPath)?.collection }) })),
  }, board.cols);
  chart.series = chart.series.map((s, j) => ({ ...s, id: `${id}s${j + 1}` }));
  const saved = await saveBoard(ctx, ctx.instance.id, { ...board, charts: [...board.charts, chart] });
  await rebuildIndex(ctx).catch(() => {});
  ctx.events.emit('custom-charts.updated', { ts: Date.now() }, { instanceId: ctx.instance.id });
  const stats = summary(await runQuery(ctx, saved, { range: timeRange, chartIds: [id], boardInstanceId: ctx.instance.id }), false);
  return { created: id, chartCount: saved.charts.length, stats };
}

const RANGES_CONFIG = ['1h', '6h', '24h', '7d'];

/** Découverte : sources de métriques (instances actives des autres modules), types de graphiques, tableaux existants. */
export async function getCatalog(_args, ctx) {
  const catalog = await buildCatalog(ctx);
  const names = new Map((await ctx.metrics.listSources()).filter((s) => s.moduleId === ctx.moduleId).flatMap((s) => s.instances.map((i) => [i.id, i.name])));
  const sources = catalog.modules.filter((m) => m.moduleId !== ctx.moduleId).flatMap((m) => m.instances.filter((i) => i.enabled !== false).map((i) => ({
    sourceModule: m.moduleId, instanceId: i.id, instanceName: i.name,
    availableMetrics: i.metrics.slice(0, 80).map((x) => ({ metricPath: x.path, unit: x.unitHint || null, last: x.last, recommendedChartType: x.unitHint === '%' ? 'gauge' : 'line' })),
    ...(i.metrics.length > 80 ? { truncated: i.metrics.length } : {}),
  })));
  const boards = (await allBoards(ctx)).map(({ instanceId, board }) => ({ instanceId, name: names.get(instanceId) ?? null, cols: board.cols, charts: board.charts.length, freeSlots: Math.max(0, MAX_CHARTS - board.charts.length), titles: board.charts.map((c) => c.title?.fr ?? c.title?.en) }));
  return {
    sources, chartTypes: [...CHART_TYPES, 'stat'], unsupportedChartTypes: ['pie', 'donut'], timeRanges: Object.keys(RANGES), dashboardDefaultRanges: RANGES_CONFIG,
    limits: { chartsPerDashboard: MAX_CHARTS, seriesPerChart: MAX_SERIES, cols: [1, 2, 3, 4], gridSpan: [1, 2] }, existingDashboards: boards,
  };
}

async function buildCharts(charts, board, ctx, warnings) {
  if (!Array.isArray(charts) || !charts.length) throw fail('invalid_input');
  if (board.charts.length + charts.length > MAX_CHARTS) throw Object.assign(fail('too_many_charts'), { remaining: MAX_CHARTS - board.charts.length });
  const catalog = await buildCatalog(ctx, { force: true });
  const stamp = Date.now().toString(36);
  const items = charts.map((c, i) => buildChart({ ...c, __i: i }, { id: `ai${stamp}${i + 1}`, catalog, cols: board.cols, warnings }));
  return placeCharts(items, board.charts, board.cols);
}

const touch = async (ctx, id) => { await rebuildIndex(ctx).catch(() => {}); invalidateCatalog(); ctx.events.emit('custom-charts.updated', { ts: Date.now() }, { instanceId: id }); };

/** Création atomique : validation complète AVANT écriture, puis instance + tableau ; rollback de l'instance si l'étape B échoue. */
export async function createConfiguredDashboard({ name, refreshSec = 30, defaultRange = '6h', cols = 2, charts }, ctx) {
  if (!ctx.instances) throw fail('unavailable');
  const warnings = [];
  const empty = { cols, charts: [], probes: [], title: String(name).slice(0, 80) };
  const placed = await buildCharts(charts, { ...empty }, ctx, warnings);
  const created = await ctx.instances.create({ name, config: { refreshSec, defaultRange } });
  try {
    await saveBoard(ctx, created.id, { ...empty, charts: placed });
  } catch (e) {
    await deleteBoard(ctx, created.id).catch(() => {});
    await ctx.instances.remove(created.id).catch(() => {});
    throw fail(e?.code ?? 'dashboard_configuration_failed');
  }
  await touch(ctx, created.id);
  return { instanceId: created.id, name: created.name, chartCount: placed.length, warnings, workspaceHint: `Ouvrir l'application Custom Charts puis choisir l'instance « ${created.name} ».` };
}

export async function addChartsToInstance({ charts }, ctx) {
  const board = await loadBoard(ctx, ctx.instance.id);
  const warnings = [];
  const placed = await buildCharts(charts, board, ctx, warnings);
  await saveBoard(ctx, ctx.instance.id, { ...board, charts: [...board.charts, ...placed] });
  await touch(ctx, ctx.instance.id);
  return { instanceId: ctx.instance.id, added: placed.length, chartCount: board.charts.length + placed.length, warnings };
}
