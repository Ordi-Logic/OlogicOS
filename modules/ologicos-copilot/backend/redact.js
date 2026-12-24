// Masquage des valeurs sensibles avant tout envoi au LLM, au navigateur ou à la base.
const SENSITIVE = /pass(word|wd|phrase)?|secret|token|api[-_]?key|credential|private[-_]?key|authorization|community|cookie/i;
export const MASK = '********';
const MAX_DEPTH = 8;

/** Copie profonde dont les valeurs des clés sensibles sont remplacées par `********`. */
export function redactDeep(v, depth = 0) {
  if (v === null || typeof v !== 'object') return v;
  if (depth >= MAX_DEPTH) return '[…]';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString(); // sinon copiée en `{}`
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = SENSITIVE.test(k) && x !== null && x !== undefined && x !== '' ? MASK : redactDeep(x, depth + 1);
  return out;
}

/** JSON borné (marque `truncated`) : le contexte du LLM et l'interface n'ont jamais plus de `max` caractères. */
export function boundedJson(value, max = 12_000) {
  let s;
  try { s = typeof value === 'string' ? value : JSON.stringify(value ?? null, (_, x) => (typeof x === 'bigint' ? x.toString() : x)); } catch { s = '"[non sérialisable]"'; }
  return s.length > max ? `${s.slice(0, max)}…[truncated ${s.length - max} chars]` : s;
}
