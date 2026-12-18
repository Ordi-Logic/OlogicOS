// Audit des routes relayées : le satellite n'a pas d'auditeur (pas de MongoDB). Il collecte les `audit(req, action, extra)` du module
// pendant la requête et les renvoie avec la réponse ; le MAÎTRE les valide puis les écrit avec l'identité de la requête d'origine.
const ACTION = /^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+){1,4}$/;
const OUTCOMES = new Set(['success', 'failure']);
const MAX_ENTRIES = 20;
const MAX_META_BYTES = 2048;

/** Entrées d'audit acceptées : action préfixée par le module, cible limitée à l'instance relayée, méta bornée. Jamais d'exception. */
export function sanitizeRelayAudits(moduleId, audits, { satelliteId, instanceId = null } = {}) {
  if (!Array.isArray(audits)) return [];
  const out = [];
  for (const a of audits.slice(0, MAX_ENTRIES)) {
    if (!a || typeof a.action !== 'string' || a.action.length > 80 || !ACTION.test(a.action) || !a.action.startsWith(`${moduleId}.`)) continue;
    let meta = {};
    try { const j = JSON.stringify(a.meta ?? {}); if (j.length <= MAX_META_BYTES) meta = JSON.parse(j); } catch { /* méta ignorée */ }
    const tid = a.target?.id != null ? String(a.target.id) : null;
    const target = instanceId && tid === String(instanceId) ? { type: 'instance', id: tid } : undefined; // jamais une autre cible que l'instance relayée
    out.push({ action: a.action, outcome: OUTCOMES.has(a.outcome) ? a.outcome : 'success', target, meta: { ...meta, satelliteId: String(satelliteId) } });
  }
  return out;
}
