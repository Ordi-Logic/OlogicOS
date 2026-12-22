// Tri, regroupement hiérarchique et agrégations d'un jeu de lignes plates. Fonctions pures, déterministes, sans I/O.
// Résultat archivé : arbre { count, aggs[], children[] | rows[][] } ; `rows` ne contient que les colonnes affichées.

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
const NUMERIC_RE = /^-?(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}(:?\d{2})?)?)?$/;

const valueOf = (row, field) => (Object.hasOwn(row, field) ? row[field] ?? null : null);
const isEmpty = (v) => v === null || v === undefined || v === '';

/** Valeur numérique d'une cellule : nombre, ou chaîne numérique (`numeric` / `DECIMAL` arrivent en texte). null sinon. */
export function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !NUMERIC_RE.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Comparaison naturelle de deux valeurs non vides : nombres, dates ISO, booléens, puis texte (accents, chiffres). */
export function compareValues(a, b) {
  const na = toNumber(a); const nb = toNumber(b);
  if (na !== null && nb !== null) return na - nb;
  if (typeof a === 'string' && typeof b === 'string' && ISO_RE.test(a) && ISO_RE.test(b)) {
    const da = Date.parse(a); const db = Date.parse(b);
    if (Number.isFinite(da) && Number.isFinite(db)) return da - db;
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return collator.compare(String(a), String(b));
}

/** Les valeurs vides sont placées selon `nullsLast`, indépendamment du sens du tri. */
function compareDirected(a, b, direction, nullsLast = true) {
  const ea = isEmpty(a); const eb = isEmpty(b);
  if (ea || eb) return ea === eb ? 0 : (ea === nullsLast ? 1 : -1);
  return direction === 'desc' ? -compareValues(a, b) : compareValues(a, b);
}

/** Tri stable multi-critères ; ne modifie pas `rows`. */
export function sortRows(rows, sortBy = []) {
  if (!sortBy.length) return [...rows];
  return [...rows].sort((x, y) => {
    for (const s of sortBy) {
      const d = compareDirected(valueOf(x, s.field), valueOf(y, s.field), s.direction, s.nullsLast !== false);
      if (d) return d;
    }
    return 0;
  });
}

// Efface le bruit binaire des flottants (0.1 + 0.2) sans toucher aux décimales significatives.
const tidy = (n) => Number(n.toPrecision(15));

/** Agrégats d'un ensemble de LIGNES (jamais recomposés depuis les sous-groupes : une moyenne de moyennes serait fausse). */
export function aggregate(rows, aggregations = []) {
  return aggregations.map(({ field, operation }) => {
    if (operation === 'count') return field === '*' ? rows.length : rows.reduce((n, r) => n + (isEmpty(valueOf(r, field)) ? 0 : 1), 0);
    let n = 0; let sum = 0; let min = Infinity; let max = -Infinity;
    for (const r of rows) {
      const v = toNumber(valueOf(r, field));
      if (v === null) continue;
      n++; sum += v; if (v < min) min = v; if (v > max) max = v;
    }
    if (!n) return null;
    if (operation === 'sum') return tidy(sum);
    if (operation === 'avg') return tidy(sum / n);
    return operation === 'min' ? min : max;
  });
}

function sortGroups(groups, level) {
  const by = level.sortByAggregation;
  return groups.sort((x, y) => {
    if (by) { const d = compareDirected(x.aggs[by.index], y.aggs[by.index], by.direction); if (d) return d; }
    return compareDirected(x.key, y.key, level.sortDirection ?? 'asc');
  });
}

function buildNode(rows, depth, config) {
  const node = { count: rows.length, aggs: aggregate(rows, config.aggregations) };
  const level = config.groupBy[depth];
  if (!level) {
    if (!config.summaryOnly) node.rows = rows.map((r) => config.columns.map((c) => valueOf(r, c.field)));
    return node;
  }
  const buckets = new Map();
  for (const r of rows) {
    const v = valueOf(r, level.field);
    const key = isEmpty(v) ? null : v;
    const id = JSON.stringify(key);
    let b = buckets.get(id);
    if (!b) { b = { key, rows: [] }; buckets.set(id, b); }
    b.rows.push(r);
  }
  node.children = sortGroups([...buckets.values()].map((b) => ({ key: b.key, ...buildNode(b.rows, depth + 1, config) })), level);
  return node;
}

/**
 * transformDataset(rows, config, { truncated }) → données résolues d'une section `database_query_report`.
 * `config` = configuration validée (validate.js) : columns, groupBy, aggregations, sortBy, summaryOnly.
 * Le tri des lignes précède le regroupement : il s'applique donc à l'intérieur de chaque groupe.
 */
export function transformDataset(rows, config, { truncated = false } = {}) {
  const cfg = { ...config, groupBy: config.groupBy ?? [], aggregations: config.aggregations ?? [] };
  return {
    columns: cfg.columns,
    groupBy: cfg.groupBy.map(({ field, label, pageBreakBetweenGroups }) => ({ field, label: label || field, pageBreakBetweenGroups: !!pageBreakBetweenGroups })),
    aggregations: cfg.aggregations.map(({ field, operation, label }) => ({ field, operation, label: label || '' })),
    summaryOnly: !!cfg.summaryOnly,
    rowCount: rows.length,
    sourceTruncated: !!truncated,
    tree: buildNode(sortRows(rows, config.sortBy), 0, cfg),
  };
}

/** Champs de la source nécessaires au rendu (projection envoyée aux extracteurs en mode visuel / find). */
export function requiredFields(config) {
  const out = new Set(config.columns.map((c) => c.field));
  for (const g of config.groupBy ?? []) out.add(g.field);
  for (const a of config.aggregations ?? []) if (a.field !== '*') out.add(a.field);
  for (const s of config.sortBy ?? []) out.add(s.field);
  return [...out];
}

/** Réduit l'arbre à `max` lignes de détail (archive trop volumineuse) : les agrégats restent ceux du jeu complet. */
export function shrinkTree(data, max) {
  let left = max; let cut = false;
  const walk = (node) => {
    if (node.rows) { if (node.rows.length > left) { node.rows = node.rows.slice(0, left); cut = true; } left -= node.rows.length; }
    for (const c of node.children ?? []) walk(c);
  };
  walk(data.tree);
  if (cut) data.displayTruncated = true;
  return cut;
}
