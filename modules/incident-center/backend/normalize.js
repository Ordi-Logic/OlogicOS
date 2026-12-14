// Contrat de payload standard des alertes (rétrocompatible : tout est optionnel) et nettoyage strict.
//   { title?, summary?, entity?: { type, id, name, ip }, metrics?: [{ label, value, unit, threshold, direction? }],
//     rawOutput?, suggestedActions?: [{ label, actionType, payload }] }
// Les valeurs sont bornées et expurgées des secrets : les incidents sont lisibles par les `viewer` et exposés au MCP.

export const ENTITY_TYPES = new Set(['vm', 'container', 'host', 'switch', 'database', 'certificate', 'service', 'backup-job', 'sensor']);
export const ACTION_TYPES = new Set(['restart', 'vacuum', 'renew-cert', 'open', 'custom']);
const RAW_MAX = 4096;

const strip = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
export const bound = (s, n) => strip(s).replace(/[\r\n\t]+/g, ' ').trim().slice(0, n);

const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED]'],
  [/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [/(:\/\/[^\s/:@]+:)[^\s/@]+(@)/g, '$1[REDACTED]$2'],
  [/((?:pass(?:word|wd)?|pwd|secret|token|api[-_]?key|apikey|authorization|credential)s?["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1[REDACTED]'],
];
/** Texte multi-lignes expurgé (secrets) et borné ; conserve les retours à la ligne. */
export function redact(text, max = RAW_MAX) {
  let out = strip(text);
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out.replace(/\r\n?/g, '\n').trim().slice(0, max);
}

const scalar = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' || typeof v === 'boolean' ? bound(v, 120) : null);

export function normalizeMetric(m) {
  if (!m || typeof m !== 'object') return null;
  const label = bound(m.label, 80); const value = scalar(m.value);
  if (!label || value === null) return null;
  return { label, value, unit: bound(m.unit, 16), threshold: scalar(m.threshold), direction: m.direction === 'below' ? 'below' : 'above' };
}

/** `ok` | `warn` | `danger` | `unknown` : seuil franchi ⇒ gravité de l'incident ; sans seuil numérique ⇒ unknown. */
export function metricState(m, severity) {
  const v = typeof m.value === 'number' ? m.value : Number(m.value); const t = typeof m.threshold === 'number' ? m.threshold : Number(m.threshold);
  if (m.threshold === null || m.threshold === '' || !Number.isFinite(v) || !Number.isFinite(t)) return 'unknown';
  const breached = m.direction === 'below' ? v < t : v >= t;
  return !breached ? 'ok' : severity === 'critical' ? 'danger' : 'warn';
}

/** Lit le bloc standard d'un payload. Toujours un objet, jamais d'exception. */
export function normalizePayload(payload) {
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const e = p.entity && typeof p.entity === 'object' ? p.entity : null;
  const entity = e ? {
    type: ENTITY_TYPES.has(e.type) ? e.type : e.type ? 'service' : null,
    id: e.id != null ? bound(e.id, 128) : null, name: e.name != null ? bound(e.name, 160) : null, ip: e.ip != null ? bound(e.ip, 64) : null,
  } : null;
  return {
    title: bound(p.title, 200) || null,
    summary: bound(p.summary, 500) || null,
    entity,
    metrics: (Array.isArray(p.metrics) ? p.metrics : []).slice(0, 20).map(normalizeMetric).filter(Boolean),
    rawOutput: typeof p.rawOutput === 'string' && p.rawOutput ? redact(p.rawOutput) : null,
    suggestedActions: (Array.isArray(p.suggestedActions) ? p.suggestedActions : []).slice(0, 5)
      .filter((a) => a && typeof a === 'object' && bound(a.label, 80))
      .map((a) => ({ label: bound(a.label, 80), actionType: ACTION_TYPES.has(a.actionType) ? a.actionType : 'custom', payload: safePayload(a.payload) })),
  };
}

/** Charge utile d'action : objet plat de scalaires (informatif, jamais exécuté par le module). */
function safePayload(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return {};
  return Object.fromEntries(Object.entries(p).slice(0, 10).map(([k, v]) => [bound(k, 40), scalar(v)]).filter(([k, v]) => k && v !== null));
}
