// Moteur d'agrégation temporelle : N séries hétérogènes → grille commune (time-bucketing MongoDB `$dateTrunc`).
import { toExpr } from './paths.js';
import { RANGES, BUCKETS } from './validate.js';
import { runDbSeries } from './dbSource.js';

const MAX_POINTS = 720;
const CONCURRENCY = 4;
const GROUP_ACC = { avg: '$avg', max: '$max', min: '$min', sum: '$sum', last: '$last' };

/** Collection par défaut d'une source : `samples` si déclarée, sinon la première. */
export function resolveCollection(ctx, moduleId, wanted) {
  if (wanted) return wanted;
  return moduleId === 'custom-charts' ? 'series' : 'samples';
}

/** Pipeline d'une série. `from`/`to` en ms epoch ; `bucketMs` multiple de 60 000. */
export function buildPipeline(series, { timeField, from, to, bucketMs, instanceId }) {
  const agg = GROUP_ACC[series.aggregation] ? series.aggregation : 'avg';
  const probe = series.metricPath.startsWith('probe:') ? series.metricPath.slice(6) : null;
  const match = { instanceId: String(series.instanceId), [timeField]: { $gte: new Date(from), $lt: new Date(to) } };
  if (probe) { match.probeId = probe; match.instanceId = String(instanceId ?? series.instanceId); }
  const valueExpr = probe ? { $cond: [{ $isNumber: '$v' }, '$v', null] } : toExpr(series.metricPath);
  const p = [{ $match: match }];
  if (agg === 'last') p.push({ $sort: { [timeField]: 1 } });
  p.push({ $project: { _id: 0, t: `$${timeField}`, v: valueExpr } });
  p.push({ $match: { v: { $ne: null } } });
  p.push({ $group: { _id: { $dateTrunc: { date: '$t', unit: 'minute', binSize: Math.max(1, Math.round(bucketMs / 60_000)) } }, v: { [GROUP_ACC[agg]]: '$v' }, n: { $sum: 1 } } });
  p.push({ $sort: { _id: 1 } });
  return p;
}

export function gridOf(from, to, bucketMs) {
  const start = Math.floor(from / bucketMs) * bucketMs;
  const n = Math.min(MAX_POINTS, Math.max(1, Math.ceil((to - start) / bucketMs)));
  return { start, n, times: Array.from({ length: n }, (_, i) => start + i * bucketMs) };
}

/** rows [{_id:Date, v}] → tableau aligné (null si absent). */
export function align(rows, grid, bucketMs) {
  const out = new Array(grid.n).fill(null);
  for (const r of rows) {
    const i = Math.round((new Date(r._id).getTime() - grid.start) / bucketMs);
    if (i >= 0 && i < grid.n && typeof r.v === 'number' && Number.isFinite(r.v)) out[i] = r.v;
  }
  return out;
}

/** Interpolation linéaire des trous internes d'au plus `maxGap` buckets ; les bords restent null. */
export function fillLinear(points, maxGap = 10) {
  const out = points.slice();
  let prev = -1;
  for (let i = 0; i < out.length; i++) {
    if (out[i] === null) continue;
    if (prev >= 0 && i - prev > 1 && i - prev - 1 <= maxGap) {
      for (let k = prev + 1; k < i; k++) out[k] = out[prev] + ((out[i] - out[prev]) * (k - prev)) / (i - prev);
    }
    prev = i;
  }
  return out;
}

export function statsOf(points) {
  const v = points.filter((x) => x !== null);
  if (!v.length) return { min: null, max: null, avg: null, last: null, count: 0 };
  return { min: Math.min(...v), max: Math.max(...v), avg: v.reduce((a, b) => a + b, 0) / v.length, last: v[v.length - 1], count: v.length };
}

export const transform = (points, mul = 1, off = 0) => points.map((x) => (x === null ? null : x * mul + off));

async function pool(items, n, fn) {
  const res = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; res[k] = await fn(items[k]); }
  }));
  return res;
}

/**
 * Exécute les graphiques d'un tableau. `canRead(moduleId)` applique le RBAC (allowedModules).
 * Retourne { from, to, bucketMs, range, coverage, charts:[{id, series:[{id, points, stats, error?}]}] }.
 */
export async function runQuery(ctx, board, { range = '1h', from, to, chartIds, boardInstanceId, canRead = () => true, actor = 'custom-charts', now = Date.now() } = {}) {
  const span = RANGES[range] ?? RANGES['1h'];
  const end = to ?? now;
  const start = from ?? end - span;
  const bucketMs = from !== undefined ? Math.max(60_000, Math.ceil((end - start) / MAX_POINTS / 60_000) * 60_000) : BUCKETS[range] ?? 60_000;
  const grid = gridOf(start, end, bucketMs);
  const charts = (board.charts ?? []).filter((c) => !chartIds || chartIds.includes(c.id));
  const jobs = charts.flatMap((c) => c.series.map((s) => ({ c, s })));
  let coverage = null;
  const results = await pool(jobs, CONCURRENCY, async ({ c, s }) => {
    const base = { id: s.id, chartId: c.id };
    try {
      if (!canRead(s.moduleId)) return { ...base, points: grid.times.map(() => null), stats: statsOf([]), error: 'forbidden' };
      if (s.db) {
        let dbPts = await runDbSeries(ctx, s, grid, { bucketMs, end, actor });
        if (c.fill === 'linear') dbPts = fillLinear(dbPts);
        dbPts = transform(dbPts, s.multiplier ?? 1, s.offset ?? 0);
        const first = dbPts.findIndex((x) => x !== null);
        if (first >= 0) coverage = coverage === null ? grid.times[first] : Math.min(coverage, grid.times[first]);
        return { ...base, points: dbPts, stats: statsOf(dbPts) };
      }
      const col = ctx.metrics.collection(s.moduleId, resolveCollection(ctx, s.moduleId, s.collection));
      const rows = await col.aggregate(buildPipeline(s, { timeField: col.timeField, from: grid.start, to: end, bucketMs, instanceId: boardInstanceId })).toArray();
      let pts = align(rows, grid, bucketMs);
      if (c.fill === 'linear') pts = fillLinear(pts);
      pts = transform(pts, s.multiplier ?? 1, s.offset ?? 0);
      if (rows.length) { const first = new Date(rows[0]._id).getTime(); coverage = coverage === null ? first : Math.min(coverage, first); }
      return { ...base, points: pts, stats: statsOf(pts) };
    } catch (e) {
      return { ...base, points: grid.times.map(() => null), stats: statsOf([]), error: e?.code === 'unknown_collection' ? 'unknown_source' : (s.db && ['TIMEOUT', 'FORBIDDEN', 'UNAVAILABLE'].includes(e?.code)) ? e.code.toLowerCase() : 'query_failed' };
    }
  });
  return {
    from: grid.start, to: end, bucketMs, range, times: grid.times,
    partial: coverage !== null && coverage > grid.start + bucketMs * 2,
    coverage,
    charts: charts.map((c) => ({ id: c.id, series: results.filter((r) => r.chartId === c.id).map(({ chartId, ...r }) => r) })),
  };
}
