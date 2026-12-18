/**
 * Un module est « délégable » à un satellite s'il n'a besoin d'aucun service d'état global du cœur (`permissions` : MCP,
 * intégrations, stockage, temps réel utilisateur, licence…) et n'est pas `singleton`. Le manifeste peut aussi se fermer
 * explicitement : `"satellite": { "supported": false }`.
 */
export function delegable(manifest) {
  if (!manifest) return { ok: false, reason: 'MODULE_UNKNOWN' };
  if (manifest.satellite?.supported === false) return { ok: false, reason: 'MODULE_NOT_DELEGABLE' };
  if (manifest.singleton) return { ok: false, reason: 'MODULE_SINGLETON' };
  if ((manifest.permissions ?? []).length) return { ok: false, reason: 'MODULE_NEEDS_CORE_SERVICES' };
  return { ok: true, reason: null };
}
