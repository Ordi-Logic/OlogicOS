// Résolution de variables {{chemin}} SANS eval : seuls des chemins `racine.a.b[0]` sur un contexte borné.
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const ROOTS = new Set(['trigger', 'steps', 'rule', 'now']);
const TPL = /\{\{([^{}]*)\}\}/g;
const WHOLE = /^\s*\{\{([^{}]*)\}\}\s*$/;
const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DEPTH = 8;
export const MAX_RESULT_CHARS = 16_384;

export class TemplateError extends Error {
  constructor(code, detail) { super(detail ? `${code}: ${detail}` : code); this.code = code; }
}

/** "trigger.payload.items[0].ip" → ['trigger','payload','items',0,'ip'] ; lève TemplateError si invalide. */
export function parsePath(expr) {
  const src = String(expr).trim();
  if (!src || src.length > 200) throw new TemplateError('BAD_PATH', src.slice(0, 40));
  const out = [];
  for (const part of src.split('.')) {
    const m = /^([^[\]]+)((?:\[\d{1,3}\])*)$/.exec(part);
    if (!m || !SEGMENT.test(m[1]) || FORBIDDEN.has(m[1])) throw new TemplateError('BAD_PATH', src.slice(0, 40));
    out.push(m[1]);
    for (const idx of m[2].matchAll(/\[(\d+)\]/g)) out.push(Number(idx[1]));
  }
  if (!ROOTS.has(out[0])) throw new TemplateError('BAD_ROOT', String(out[0]));
  return out;
}

/** Lit un chemin dans `scope` : propriétés propres uniquement. `undefined` si absent. */
export function readPath(scope, segments) {
  let cur = scope;
  for (const seg of segments) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (typeof seg === 'number' ? !Array.isArray(cur) : Array.isArray(cur) || !Object.hasOwn(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

const show = (v) => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 2000);
  return String(v);
};

/** Résout une chaîne. Un unique {{x}} conserve le type ; sinon interpolation textuelle. `strict` : variable absente ⇒ erreur. */
export function resolveString(str, scope, { strict = true } = {}) {
  const whole = WHOLE.exec(str);
  const get = (expr) => {
    const v = readPath(scope, parsePath(expr));
    if (v === undefined && strict) throw new TemplateError('UNKNOWN_VARIABLE', String(expr).trim().slice(0, 60));
    return v;
  };
  if (whole) { const v = get(whole[1]); return v === undefined ? '' : structuredClone(v); }
  const out = str.replace(TPL, (_m, expr) => show(get(expr)));
  if (out.length > MAX_RESULT_CHARS) throw new TemplateError('TOO_LARGE');
  return out;
}

/** Résout récursivement les VALEURS (jamais les clés) d'un objet/tableau JSON. */
export function resolveDeep(value, scope, opts = {}, depth = 0) {
  if (depth > MAX_DEPTH) throw new TemplateError('TOO_DEEP');
  if (typeof value === 'string') return value.includes('{{') ? resolveString(value, scope, opts) : value;
  if (Array.isArray(value)) return value.map((v) => resolveDeep(v, scope, opts, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN.has(k)) throw new TemplateError('BAD_KEY', k);
      out[k] = resolveDeep(v, scope, opts, depth + 1);
    }
    return out;
  }
  return value;
}

/** Variables {{…}} utilisées (validation à l'enregistrement : chemins bien formés, racines autorisées). */
export function validateTemplates(value, depth = 0) {
  if (depth > MAX_DEPTH) throw new TemplateError('TOO_DEEP');
  if (typeof value === 'string') { for (const m of value.matchAll(TPL)) parsePath(m[1]); return; }
  if (Array.isArray(value)) { value.forEach((v) => validateTemplates(v, depth + 1)); return; }
  if (value && typeof value === 'object') Object.values(value).forEach((v) => validateTemplates(v, depth + 1));
}
