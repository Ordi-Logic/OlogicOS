// Construction & placement des graphiques créés par l'IA (fonctions pures, testables sans Mongo).
// Le modèle réel n'a pas de coordonnées x/y : l'ordre du tableau + `gridSpan` (1|2) sur `board.cols` (1–4) forment la grille.
import { validateChart, MAX_CHARTS, MAX_SERIES } from './validate.js';
import { catalogHas } from './catalog.js';

const fail = (code, where) => Object.assign(new Error(code), { code, statusCode: 400, where });
/** Alias acceptés côté IA → type réel du module (pie/donut n'existent pas : refus explicite). */
const TYPE_ALIAS = { stat: 'stat-sparkline' };
const HEIGHT_BY_TYPE = { gauge: 'compact', 'stat-sparkline': 'compact' };
const WIDE_SERIES = 3;

/** Seuil unique par série : `critical` prioritaire. L'autre borne est signalée (pas de perte silencieuse). */
export function mapThresholds(th, warnings, title) {
  if (!th || (th.warning === undefined && th.critical === undefined)) return {};
  if (th.critical !== undefined) {
    if (th.warning !== undefined) warnings.push(`${title}: un seul seuil par série est supporté, seul "critical" (${th.critical}) est appliqué`);
    return { thresholdValue: th.critical, thresholdColor: 'danger' };
  }
  return { thresholdValue: th.warning, thresholdColor: 'warn' };
}

/** Entrée IA → graphique validé (`validateChart`). Chaque série doit exister dans le catalogue réel. */
export function buildChart(input, { id, catalog, cols, warnings = [], now = Date.now() }) {
  const where = `charts[${input?.__i ?? 0}]`;
  const type = TYPE_ALIAS[input.chartType] ?? input.chartType ?? 'line';
  if (['pie', 'donut'].includes(input.chartType)) throw fail('unsupported_chart_type', `${where}.chartType`);
  if (!Array.isArray(input.series) || input.series.length < 1 || input.series.length > MAX_SERIES) throw fail('invalid_input', `${where}.series`);
  const th = mapThresholds(input.thresholds, warnings, String(input.title ?? where));
  const series = input.series.map((s, i) => {
    if (!catalogHas(catalog, s)) throw fail('unknown_metric', `${where}.series[${i}]`);
    const col = catalog.modules.find((m) => m.moduleId === s.moduleId)?.instances.find((x) => x.id === String(s.instanceId))?.metrics.find((x) => x.path === s.metricPath)?.collection;
    const { color: _c, id: _i, ...rest } = s; // couleurs imposées par le cœur du module (series-N), jamais d'hex
    return { ...rest, label: s.label ?? s.metricPath, unit: s.unit ?? input.unit ?? '', color: `series-${(i % 6) + 1}`, ...(s.collection || !col ? {} : { collection: col }), ...th };
  });
  const chart = validateChart({
    id, title: { fr: input.title, en: input.title }, chartType: type, series,
    gridSpan: input.gridSpan, height: input.height ?? HEIGHT_BY_TYPE[type] ?? 'normal',
  }, cols, where);
  chart.series = chart.series.map((s, j) => ({ ...s, id: `${id}s${j + 1}` }));
  return { chart, explicitSpan: input.gridSpan !== undefined, now };
}

const spanOf = (c) => c.gridSpan ?? 1;
/** Position (0..cols-1) du prochain emplacement libre dans la ligne courante après les graphiques existants. */
export function fillAfter(charts, cols) {
  let used = 0;
  for (const c of charts) { const s = Math.min(spanOf(c), cols); if (used + s > cols) used = 0; used += s; if (used >= cols) used = 0; }
  return used;
}

/**
 * Attribue `gridSpan` aux graphiques sans valeur explicite : séries nombreuses → largeur 2 ; le dernier graphique seul en bout de
 * ligne prend la largeur restante (max 2) pour éviter un trou. Retourne les graphiques dans l'ordre, à la suite de `existing`.
 */
export function placeCharts(items, existing, cols) {
  let used = fillAfter(existing, cols);
  return items.map(({ chart, explicitSpan }, i) => {
    let span = chart.gridSpan;
    if (!explicitSpan) {
      span = chart.series.length > WIDE_SERIES && cols >= 2 ? 2 : 1;
      if (i === items.length - 1 && cols - used >= 2) span = 2;
    }
    span = Math.min(span, cols, 2);
    if (used + span > cols) used = 0;
    used += span; if (used >= cols) used = 0;
    return { ...chart, gridSpan: span };
  });
}

export const capacityLeft = (board) => Math.max(0, MAX_CHARTS - board.charts.length);
