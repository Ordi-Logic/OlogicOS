const SECRET_KEY = /pass|secret|token|api[-_ ]?key|credential|authorization|community|cookie|private/i;
export const MASK = '********';

/** Copie expurgée : clés sensibles masquées, chaînes et profondeur bornées. */
export function redact(value, depth = 0) {
  if (depth > 8) return '[…]';
  if (typeof value === 'string') return value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 100)) out[k] = SECRET_KEY.test(k) ? MASK : redact(v, depth + 1);
    return out;
  }
  return value;
}

/** Expurge puis borne la taille sérialisée ; au-delà, on garde un aperçu texte. */
export function bound(value, maxChars) {
  const r = redact(value);
  let s;
  try { s = JSON.stringify(r); } catch { return { truncated: true, preview: '[non sérialisable]' }; }
  if (s === undefined || s.length <= maxChars) return r;
  return { truncated: true, preview: s.slice(0, maxChars) };
}
