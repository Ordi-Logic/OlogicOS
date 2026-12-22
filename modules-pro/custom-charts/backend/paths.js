// Chemins de métriques : `totals.cpu`, `nodes[pve1].cpu`, `gw[WAN_DHCP].rttMs`, `probe:<id>`.
// Le chemin est PARSÉ en AST puis traduit en expressions Mongo : jamais d'interpolation de chaîne dans un pipeline.
const SEG = /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/;
const KEY = /^[A-Za-z0-9_.:@ -]{1,60}$/;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

/** → [{ field } | { field, key }]. Lève { code:'invalid_path' }. Format : seg(.seg)* où seg = nom | nom[valeur]. */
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
  if (out.length > 6) throw bad();
  if (out[out.length - 1].key !== undefined) throw bad(); // la feuille est un champ numérique
  return out;
}

export const isValidPath = (p) => { try { parsePath(p); return true; } catch { return false; } };

/** Noms de dimension d'un tableau d'objets, par ordre de préférence. */
export const DIMENSION_KEYS = ['name', 'id', 'key', 'label'];

/**
 * Aplatit un document en { chemin → nombre } (feuilles numériques finies seulement).
 * Tableaux d'objets : clé de dimension = premier champ string parmi DIMENSION_KEYS ; sinon tableau ignoré.
 */
export function flattenNumeric(doc, { skip = new Set(['_id', 'instanceId', 'ts']) } = {}) {
  const out = {};
  const walk = (node, prefix, depth) => {
    if (depth > 5 || node === null || typeof node !== 'object' || node instanceof Date) return;
    if (Array.isArray(node)) {
      for (const el of node.slice(0, 50)) {
        if (!el || typeof el !== 'object' || Array.isArray(el)) continue;
        const dim = DIMENSION_KEYS.find((k) => typeof el[k] === 'string' && KEY.test(el[k]));
        if (!dim) continue;
        const key = el[dim];
        walk(el, `${prefix}[${key}]`, depth + 1);
      }
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if ((depth === 0 && skip.has(k)) || !SEG.test(k) || FORBIDDEN.has(k)) continue;
      const p = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'number' && Number.isFinite(v)) { if (!/\[[^\]]*\]$/.test(p)) out[p] = v; }
      else if (v && typeof v === 'object') walk(v, p, depth + 1);
    }
  };
  walk(doc, '', 0);
  // Retire les champs de dimension eux-mêmes (strings, donc déjà exclus) et les chemins dont le dernier segment est une clé.
  return out;
}

/** Traduit un chemin en expression d'agrégation Mongo (renvoie un nombre ou null). */
export function toExpr(path) {
  const segs = parsePath(path);
  let expr = '$$ROOT';
  let arrayDepth = 0;
  for (const s of segs) {
    expr = { $getField: { field: s.field, input: expr } };
    if (s.key !== undefined) {
      const dims = DIMENSION_KEYS.map((k, n) => ({ $filter: { input: { $cond: [{ $isArray: expr }, expr, []] }, as: `e${arrayDepth}_${n}`, cond: { $eq: [{ $getField: { field: k, input: `$$e${arrayDepth}_${n}` } }, s.key] } } }));
      // 1er élément dont l'une des clés de dimension vaut `key`.
      expr = { $arrayElemAt: [{ $concatArrays: dims }, 0] };
      arrayDepth++;
    }
  }
  return { $cond: [{ $and: [{ $isNumber: expr }, { $lt: [{ $abs: expr }, 1e300] }] }, expr, null] };
}
