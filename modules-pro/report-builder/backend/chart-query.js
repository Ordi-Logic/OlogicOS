// Séries temporelles d'un bloc `chart-block` : lecture SEULE via ctx.metrics (permission metrics:read).
// Chemins de métriques parsés en AST (aucune interpolation de chaîne dans un pipeline Mongo).
const SEG = /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/;
const KEY = /^[A-Za-z0-9_.:@ -]{1,60}$/;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const DIMENSION_KEYS = ['name', 'id', 'key', 'label'];
const ACC = { avg: '$avg', max: '$max', min: '$min', last: '$last' };

export const RANGE_MS = { '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000 };
/** Taille de bucket par fenêtre : ≤ 120 points. */
export const BUCKET_MS = { '24h': 900_000, '7d': 7_200_000, '30d': 21_600_000 };

export function parsePath(path) {
  const bad = () => Object.assign(new Error('invalid_path'), { code: 'invalid_path' });
  if (typeof path !== 'string' || path.length === 0 || path.length > 120) throw bad();
  const out = [];
  let i = 0;
  while (i < path.length) {
    let j = i;
    while (j < path.length && path[j] !== '.' && path[j] !== '[') j++;
    const field = path.slice(i, j);
    if (!SEG.test(field) || FORBIDDEN.has(field)) throw bad();
    let key;
    if (path[j] === '[') {
      const end = path.indexOf(']', j);
      if (end < 0) throw bad();
      key = path.slice(j + 1, end);
      if (!KEY.test(key) || key.includes('..')) throw bad();
      j = end + 1;
    }
    out.push(key === undefined ? { field } : { field, key });
    if (j < path.length) { if (path[j] !== '.' || j === path.length - 1) throw bad(); j++; }
    i = j;
  }
  if (out.length > 6 || out[out.length - 1].key !== undefined) throw bad();
  return out;
}
export const isValidPath = (p) => { try { parsePath(p); return true; } catch { return false; } };

export function toExpr(path) {
  let expr = '$$ROOT';
  let depth = 0;
  for (const s of parsePath(path)) {
    expr = { $getField: { field: s.field, input: expr } };
    if (s.key !== undefined) {
      const dims = DIMENSION_KEYS.map((k, n) => ({ $filter: { input: { $cond: [{ $isArray: expr }, expr, []] }, as: `e${depth}_${n}`, cond: { $eq: [{ $getField: { field: k, input: `$$e${depth}_${n}` } }, s.key] } } }));
      expr = { $arrayElemAt: [{ $concatArrays: dims }, 0] };
      depth++;
    }
  }
  return { $cond: [{ $and: [{ $isNumber: expr }, { $lt: [{ $abs: expr }, 1e300] }] }, expr, null] };
}

export function buildPipeline(series, { timeField, from, to, bucketMs }) {
  const agg = ACC[series.aggregation] ? series.aggregation : 'avg';
  const p = [{ $match: { instanceId: String(series.instanceId), [timeField]: { $gte: new Date(from), $lt: new Date(to) } } }];
  if (agg === 'last') p.push({ $sort: { [timeField]: 1 } });
  p.push({ $project: { _id: 0, t: `$${timeField}`, v: toExpr(series.metricPath) } });
  p.push({ $match: { v: { $ne: null } } });
  p.push({ $group: { _id: { $dateTrunc: { date: '$t', unit: 'minute', binSize: Math.max(1, Math.round(bucketMs / 60_000)) } }, v: { [ACC[agg]]: '$v' } } });
  p.push({ $sort: { _id: 1 } });
  return p;
}

export function statsOf(points) {
  const v = points.filter((x) => x !== null);
  if (!v.length) return { min: null, max: null, avg: null, last: null, count: 0 };
  return { min: Math.min(...v), max: Math.max(...v), avg: v.reduce((a, b) => a + b, 0) / v.length, last: v[v.length - 1], count: v.length };
}

/**
 * runChart(ctx, config, { periodEnd, canRead }) → { range, from, to, bucketMs, times[], partial, series:[{label, unit, points[], stats, error?}] }.
 * Une série illisible (module absent, collection inconnue, refus RBAC) porte `error` sans faire échouer le bloc.
 */
export async function runChart(ctx, config, { periodEnd = new Date(), canRead = () => true } = {}) {
  const range = RANGE_MS[config.range] ? config.range : '7d';
  const bucketMs = BUCKET_MS[range];
  const end = periodEnd.getTime();
  const start = Math.floor((end - RANGE_MS[range]) / bucketMs) * bucketMs;
  const n = Math.min(120, Math.max(1, Math.ceil((end - start) / bucketMs)));
  const times = Array.from({ length: n }, (_, i) => start + i * bucketMs);
  let coverage = null;
  const series = await Promise.all(config.series.map(async (s) => {
    const base = { label: s.label, unit: s.unit };
    const empty = (error) => ({ ...base, points: times.map(() => null), stats: statsOf([]), error });
    try {
      if (!canRead(s.moduleId)) return empty('forbidden');
      const col = ctx.metrics.collection(s.moduleId, 'samples');
      const rows = await col.aggregate(buildPipeline(s, { timeField: col.timeField, from: start, to: end, bucketMs })).toArray();
      const pts = new Array(n).fill(null);
      for (const r of rows) {
        const i = Math.round((new Date(r._id).getTime() - start) / bucketMs);
        if (i >= 0 && i < n && typeof r.v === 'number' && Number.isFinite(r.v)) pts[i] = r.v;
      }
      if (rows.length) { const first = new Date(rows[0]._id).getTime(); coverage = coverage === null ? first : Math.min(coverage, first); }
      return { ...base, points: pts, stats: statsOf(pts) };
    } catch (e) {
      return empty(e?.code === 'unknown_collection' ? 'unknown_source' : 'query_failed');
    }
  }));
  return { range, from: start, to: end, bucketMs, times, partial: coverage !== null && coverage > start + bucketMs * 2, series };
}
