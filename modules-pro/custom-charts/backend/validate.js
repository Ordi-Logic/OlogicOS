// Validation stricte de ChartBoardConfig : toute clé inconnue est rejetée, toutes les bornes sont vérifiées.
import { isValidPath } from './paths.js';
import { isDbModule, validateDb } from './dbSource.js';

export const RANGES = { '15m': 900_000, '1h': 3_600_000, '6h': 21_600_000, '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000 };
/** Bucket par défaut par fenêtre (≤ 720 points). */
export const BUCKETS = { '15m': 60_000, '1h': 60_000, '6h': 300_000, '24h': 900_000, '7d': 3_600_000, '30d': 3_600_000 };
export const CHART_TYPES = ['line', 'area', 'bar', 'gauge', 'stat-sparkline'];
export const AGGS = ['avg', 'max', 'min', 'sum', 'last'];
export const COLORS = ['series-1', 'series-2', 'series-3', 'series-4', 'series-5', 'series-6'];
export const HEIGHTS = ['compact', 'normal', 'tall'];
export const MAX_CHARTS = 6;
export const MAX_SERIES = 6;
export const MAX_PROBES = 12;

const err = (code, where) => Object.assign(new Error(code), { code, statusCode: 400, where });
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const only = (o, keys, where) => { for (const k of Object.keys(o)) if (!keys.includes(k)) throw err('invalid_input', `${where}.${k}`); };
const str = (v, max, where, { min = 1, optional = false } = {}) => {
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'string' || v.length < min || v.length > max) throw err('invalid_input', where);
  return v;
};
const num = (v, where, { optional = false, min = -1e12, max = 1e12 } = {}) => {
  if (v === undefined || v === null) { if (optional) return undefined; throw err('invalid_input', where); }
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw err('invalid_input', where);
  return v;
};
const oneOf = (v, list, where, def) => { if (v === undefined && def !== undefined) return def; if (!list.includes(v)) throw err('invalid_input', where); return v; };
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

const SERIES_KEYS = ['id', 'label', 'moduleId', 'instanceId', 'metricPath', 'collection', 'aggregation', 'color', 'yAxisId', 'unit', 'multiplier', 'offset', 'thresholdValue', 'thresholdColor', 'db'];

export function validateSeries(s, where = 'series') {
  if (!isObj(s)) throw err('invalid_input', where);
  only(s, SERIES_KEYS, where);
  const moduleId = str(s.moduleId, 40, `${where}.moduleId`);
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(moduleId)) throw err('invalid_input', `${where}.moduleId`);
  // Série « base de données » : le chemin est synthétique, la source est décrite par `db` (aucun chemin de métrique à valider).
  const isDb = s.db !== undefined;
  if (isDb && !isDbModule(moduleId)) throw err('invalid_input', `${where}.db`);
  if (!isDb && isDbModule(moduleId)) throw err('invalid_input', `${where}.metricPath`);
  const metricPath = isDb ? 'db:query' : str(s.metricPath ?? '', 120, `${where}.metricPath`);
  if (!isDb && !metricPath.startsWith('probe:') && !isValidPath(metricPath)) throw err('invalid_path', `${where}.metricPath`);
  if (!isDb && metricPath.startsWith('probe:') && !/^probe:[A-Za-z0-9_-]{1,40}$/.test(metricPath)) throw err('invalid_path', `${where}.metricPath`);
  return clean({
    id: str(s.id, 40, `${where}.id`, { optional: true }),
    label: str(s.label ?? (isDb ? s.db?.valueField ?? 'count' : metricPath), 60, `${where}.label`),
    moduleId,
    instanceId: str(s.instanceId, 64, `${where}.instanceId`),
    metricPath,
    db: isDb ? validateDb(moduleId, s.db, `${where}.db`) : undefined,
    collection: s.collection === undefined ? undefined : (/^[a-z][a-z0-9_]{0,40}$/.test(s.collection) ? s.collection : (() => { throw err('invalid_input', `${where}.collection`); })()),
    aggregation: oneOf(s.aggregation, AGGS, `${where}.aggregation`, 'avg'),
    color: oneOf(s.color, COLORS, `${where}.color`, 'series-1'),
    yAxisId: oneOf(s.yAxisId, ['left', 'right'], `${where}.yAxisId`, 'left'),
    unit: str(s.unit ?? '', 12, `${where}.unit`, { min: 0 }),
    multiplier: num(s.multiplier, `${where}.multiplier`, { optional: true }) ?? 1,
    offset: num(s.offset, `${where}.offset`, { optional: true }) ?? 0,
    thresholdValue: num(s.thresholdValue, `${where}.thresholdValue`, { optional: true }),
    thresholdColor: s.thresholdColor === undefined ? undefined : oneOf(s.thresholdColor, [...COLORS, 'warn', 'danger'], `${where}.thresholdColor`),
  });
}

export function validateChart(c, cols = 4, where = 'chart') {
  if (!isObj(c)) throw err('invalid_input', where);
  only(c, ['id', 'title', 'gridSpan', 'height', 'chartType', 'stacked', 'smooth', 'fill', 'yLeft', 'yRight', 'series'], where);
  const title = isObj(c.title) ? c.title : { fr: c.title, en: c.title };
  only(title, ['fr', 'en'], `${where}.title`);
  if (!Array.isArray(c.series) || c.series.length < 1 || c.series.length > MAX_SERIES) throw err('invalid_input', `${where}.series`);
  const axis = (a, w) => (a === undefined ? undefined : (only(a, ['min', 'max'], w), clean({ min: num(a.min, `${w}.min`, { optional: true }), max: num(a.max, `${w}.max`, { optional: true }) })));
  const gridSpan = oneOf(c.gridSpan, [1, 2], `${where}.gridSpan`, 1);
  const bool = (v, def) => (v === undefined ? def : v === true);
  return clean({
    id: str(c.id, 40, `${where}.id`, { optional: true }),
    title: { fr: str(title.fr ?? title.en ?? '', 80, `${where}.title.fr`, { min: 0 }), en: str(title.en ?? title.fr ?? '', 80, `${where}.title.en`, { min: 0 }) },
    gridSpan: Math.min(gridSpan, cols),
    height: oneOf(c.height, HEIGHTS, `${where}.height`, 'normal'),
    chartType: oneOf(c.chartType, CHART_TYPES, `${where}.chartType`, 'line'),
    stacked: bool(c.stacked, false), smooth: bool(c.smooth, true), fill: oneOf(c.fill, ['null', 'linear'], `${where}.fill`, 'null'),
    yLeft: axis(c.yLeft, `${where}.yLeft`), yRight: axis(c.yRight, `${where}.yRight`),
    series: c.series.map((s, i) => validateSeries(s, `${where}.series[${i}]`)),
  });
}

export function validateProbe(p, where = 'probe') {
  if (!isObj(p)) throw err('invalid_input', where);
  only(p, ['id', 'label', 'eventName', 'jsonPath', 'filter', 'minIntervalSec'], where);
  const jsonPath = str(p.jsonPath, 120, `${where}.jsonPath`);
  if (!/^[A-Za-z0-9_.\[\]-]{1,120}$/.test(jsonPath) || /(^|\.)(__proto__|constructor|prototype)(\.|\[|$)/.test(jsonPath) || jsonPath.includes('..')) throw err('invalid_path', `${where}.jsonPath`);
  let filter;
  if (p.filter !== undefined) {
    if (!isObj(p.filter)) throw err('invalid_input', `${where}.filter`);
    only(p.filter, ['path', 'equals'], `${where}.filter`);
    const fp = str(p.filter.path, 120, `${where}.filter.path`);
    if (!/^[A-Za-z0-9_.\[\]-]{1,120}$/.test(fp) || /(^|\.)(__proto__|constructor|prototype)(\.|\[|$)/.test(fp) || fp.includes('..')) throw err('invalid_path', `${where}.filter.path`);
    filter = { path: fp, equals: str(String(p.filter.equals), 120, `${where}.filter.equals`, { min: 0 }) };
  }
  return clean({
    id: str(p.id, 40, `${where}.id`),
    label: str(p.label, 60, `${where}.label`),
    eventName: (() => { const e = str(p.eventName, 80, `${where}.eventName`); if (!/^[a-z][a-z0-9-]*(\.[A-Za-z0-9_-]+)+$/.test(e)) throw err('invalid_input', `${where}.eventName`); return e; })(),
    jsonPath, filter,
    minIntervalSec: num(p.minIntervalSec ?? 10, `${where}.minIntervalSec`, { min: 1, max: 3600 }),
  });
}

export function validateBoard(b) {
  if (!isObj(b)) throw err('invalid_input', 'board');
  only(b, ['cols', 'charts', 'probes', 'title'], 'board');
  const cols = oneOf(b.cols, [1, 2, 3, 4], 'board.cols', 2);
  const charts = b.charts ?? [];
  const probes = b.probes ?? [];
  if (!Array.isArray(charts) || charts.length > MAX_CHARTS) throw err('invalid_input', 'board.charts');
  if (!Array.isArray(probes) || probes.length > MAX_PROBES) throw err('invalid_input', 'board.probes');
  const ids = new Set();
  const vcharts = charts.map((c, i) => {
    const v = validateChart(c, cols, `charts[${i}]`);
    v.id ??= `c${i + 1}`;
    if (ids.has(v.id)) throw err('invalid_input', `charts[${i}].id`);
    ids.add(v.id);
    v.series = v.series.map((s, j) => ({ ...s, id: s.id ?? `${v.id}s${j + 1}` }));
    return v;
  });
  const vprobes = probes.map((p, i) => validateProbe(p, `probes[${i}]`));
  if (new Set(vprobes.map((p) => p.id)).size !== vprobes.length) throw err('invalid_input', 'probes.id');
  return clean({ cols, charts: vcharts, probes: vprobes, title: b.title == null ? undefined : str(b.title, 80, 'board.title', { min: 0 }) });
}

export const defaultBoard = () => ({ cols: 2, charts: [], probes: [] });

export function validateQuery(q) {
  if (!isObj(q)) throw err('invalid_input', 'query');
  only(q, ['range', 'from', 'to', 'draft', 'chartIds', 'points'], 'query');
  const range = oneOf(q.range, Object.keys(RANGES), 'query.range', '1h');
  let from; let to;
  if (q.from !== undefined || q.to !== undefined) {
    from = num(q.from, 'query.from', { min: 0 }); to = num(q.to, 'query.to', { min: 0 });
    if (to <= from || to - from > RANGES['30d']) throw err('invalid_input', 'query.range');
  }
  return { range, from, to, draft: q.draft === undefined ? undefined : validateBoard(q.draft), chartIds: Array.isArray(q.chartIds) ? q.chartIds.slice(0, MAX_CHARTS).map(String) : undefined };
}
