// Résultats d'outils envoyés au modèle : mêmes données, moins de caractères. Toujours APRÈS `redactDeep` ; l'interface et la base
// gardent le format d'origine. Aucun arrondi ni reformatage de valeur : ce qui est retiré est toujours signalé (`omitted`).
export const RESULT_MAX = 12_000;
const TABLE_MIN_ROWS = 3;
const TABLE_MIN_FILL = 0.6; // part minimale de cellules renseignées : en dessous, les objets sont trop différents
const DIGEST_STRING = 120;
const DIGEST_KEYS = 12;
const DIGEST_NOTE = 'Older result shortened to save context. Call the tool again if you need the details.';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNil = (v) => v === null || v === undefined;
const toJson = (v) => JSON.stringify(v ?? null, (_, x) => (typeof x === 'bigint' ? x.toString() : x));
const size = (v) => toJson(v)?.length ?? 4;
const isTable = (v) => isObj(v) && Array.isArray(v.columns) && Array.isArray(v.rows);

/** Liste d'objets homogènes → { columns, rows } (clés écrites une seule fois) ; champs nuls retirés des objets. */
export function compactValue(v) {
  if (Array.isArray(v)) {
    if (v.length >= TABLE_MIN_ROWS && v.every(isObj)) {
      const columns = []; const seen = new Set(); let filled = 0;
      for (const row of v) for (const [k, x] of Object.entries(row)) {
        if (isNil(x)) continue;
        filled += 1;
        if (!seen.has(k)) { seen.add(k); columns.push(k); }
      }
      if (columns.length && filled / (columns.length * v.length) >= TABLE_MIN_FILL) {
        return { columns, rows: v.map((row) => columns.map((k) => (Object.hasOwn(row, k) && !isNil(row[k]) ? compactValue(row[k]) : null))) };
      }
    }
    return v.map((x) => (isNil(x) ? null : compactValue(x)));
  }
  if (!isObj(v)) return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => !isNil(x)).map(([k, x]) => [k, compactValue(x)]));
}

/** Début et fin conservés : la fin d'une sortie de commande ou d'un journal est souvent la plus utile. */
function cutText(s, max) {
  if (s.length <= max) return s;
  const keep = Math.max(0, max - 32);
  const head = Math.ceil(keep / 2);
  return `${s.slice(0, head)}…[${s.length - keep} chars omitted]…${s.slice(s.length - (keep - head))}`;
}

/** Nombre d'éléments dont la taille cumulée tient dans `max`, en partant du début. */
function countFitting(sizes, max) {
  let used = 0; let n = 0;
  while (n < sizes.length && used + sizes[n] + 1 <= max) { used += sizes[n] + 1; n += 1; }
  return n;
}

function shrinkList(list, max) {
  if (list.every((x) => typeof x === 'string')) {
    const sizes = list.map(size);
    const room = max - 40;
    const tail = countFitting([...sizes].reverse(), Math.floor(room * 0.6));
    const head = countFitting(sizes.slice(0, list.length - tail), Math.floor(room * 0.4));
    if (head + tail > 0) return [...list.slice(0, head), `…[${list.length - head - tail} lines omitted]…`, ...(tail ? list.slice(-tail) : [])];
  }
  const n = countFitting(list.map(size), max - 40);
  const kept = n ? list.slice(0, n) : [shrink(list[0], max - 40)];
  return list.length > kept.length ? [...kept, `…[${list.length - kept.length} items omitted]`] : kept;
}

/** Réduit une valeur à environ `max` caractères JSON en retirant des éléments entiers, jamais en tranchant le JSON. */
function shrink(v, max) {
  const len = size(v);
  if (len <= max) return v;
  if (typeof v === 'string') return cutText(v, Math.max(40, Math.floor(max * (v.length / len)) - 2)); // `len` compte les échappements
  if (Array.isArray(v)) return shrinkList(v, max);
  if (!isObj(v)) return v;
  if (isTable(v)) {
    const { rows, ...rest } = v;
    const room = max - size(rest) - 30;
    const n = countFitting(rows.map(size), room);
    const kept = n || !rows.length ? rows.slice(0, n) : [shrink(rows[0], Math.max(40, room))];
    return { ...rest, rows: kept, ...(rows.length > kept.length ? { omitted: rows.length - kept.length } : {}) };
  }
  // Les petits champs passent entiers ; les gros se partagent la place restante.
  const entries = Object.entries(v).map(([k, x]) => ({ k, x, n: size(x) }));
  let left = max - entries.reduce((a, e) => a + e.k.length + 4, 2);
  const share = new Map();
  [...entries].sort((a, b) => a.n - b.n).forEach((e, i) => {
    const part = Math.min(e.n, Math.max(20, Math.floor(left / (entries.length - i))));
    share.set(e.k, part); left -= part;
  });
  const out = {}; let used = 2; let dropped = 0;
  for (const { k, x } of entries) {
    const y = shrink(x, share.get(k));
    const n = size(y) + k.length + 4;
    if (used + n > max && used > 2) { dropped += 1; continue; }
    out[k] = y; used += n;
  }
  return dropped ? { ...out, omittedFields: dropped } : out;
}

/** Texte envoyé au modèle : compact, borné à `max` caractères, et toujours du JSON valide (sauf valeur déjà textuelle). */
export function compactResult(value, max = RESULT_MAX) {
  if (typeof value === 'string') return cutText(value, max);
  let v;
  try { v = compactValue(value); } catch { return '"[non sérialisable]"'; }
  let text;
  // Les marques d'omission peuvent dépasser un peu la cible : on resserre jusqu'à tenir.
  for (const target of [max, max * 0.85, max * 0.6, max * 0.35]) {
    text = toJson(shrink(v, Math.floor(target)));
    if (text.length <= max) return text;
  }
  return toJson({ omitted: true, preview: text.slice(0, Math.floor(max / 3)) });
}

/** Trace courte d'un ancien résultat : champs simples et nombre d'éléments par liste. */
export function digestResult(value) {
  const brief = (v, depth) => {
    if (typeof v === 'string') return v.length > DIGEST_STRING ? `${v.slice(0, DIGEST_STRING)}…` : v;
    if (Array.isArray(v)) return `[${v.length} items]`;
    if (!isObj(v)) return v;
    const entries = Object.entries(v).filter(([, x]) => !isNil(x));
    if (depth > 1) return `{${entries.length} fields}`;
    return Object.fromEntries(entries.slice(0, DIGEST_KEYS).map(([k, x]) => [k, brief(x, depth + 1)]));
  };
  return toJson({ summary: brief(value, 0), note: DIGEST_NOTE });
}

/** Outils du cœur dont la liste complète dépasse la fenêtre : le modèle reçoit l'essentiel, le contrat MCP ne change pas. */
export function projectResult(name, args, value) {
  if (!Array.isArray(value)) return value;
  if (name === 'ologicos_list_modules') {
    return value.map(({ connectors: _c, aliases: _a, tools, ...m }) => ({ ...m, toolCount: tools?.length ?? 0 }));
  }
  if (name === 'core_list_recipes' && !args?.moduleId) {
    return { recipes: value.map(({ id, description }) => ({ id, description })), note: 'Call again with `moduleId` (the part of the id before the dot) to read the steps and tools of its recipes.' };
  }
  return value;
}
