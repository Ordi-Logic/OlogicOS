import { buildCatalog, catalogHas } from './catalog.js';
import { allBoards, loadBoard, saveBoard } from './store.js';
import { validateChart, MAX_CHARTS } from './validate.js';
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
  for (const s of series) if (!catalogHas(catalog, s)) throw fail('unknown_metric');
  const id = `ai${Date.now().toString(36)}`;
  const chart = validateChart({
    id, title: { fr: title, en: title }, chartType, gridSpan: 1, height: 'normal',
    series: series.map((s, i) => ({ ...s, label: s.label ?? s.metricPath, color: `series-${(i % 6) + 1}`, ...(s.collection ? {} : { collection: catalog.modules.find((m) => m.moduleId === s.moduleId)?.instances.find((x) => x.id === String(s.instanceId))?.metrics.find((x) => x.path === s.metricPath)?.collection }) })),
  }, board.cols);
  chart.series = chart.series.map((s, j) => ({ ...s, id: `${id}s${j + 1}` }));
  const saved = await saveBoard(ctx, ctx.instance.id, { ...board, charts: [...board.charts, chart] });
  await rebuildIndex(ctx).catch(() => {});
  ctx.events.emit('custom-charts.updated', { ts: Date.now() }, { instanceId: ctx.instance.id });
  const stats = summary(await runQuery(ctx, saved, { range: timeRange, chartIds: [id], boardInstanceId: ctx.instance.id }), false);
  return { created: id, chartCount: saved.charts.length, stats };
}
