/**
 * Permissions du manifeste qu'un satellite sait servir par un pont vers le maître (`satellites/service-gateway.js`, `satellite/module-host.js`).
 * Toute autre permission (`integrations:use`, `license:read`, `events:subscribe`…) dépend d'un état
 * global du cœur et ferme la délégation. Une permission n'est ajoutée ici qu'une fois son pont livré ET testé.
 */
export const SATELLITE_BRIDGED = new Set(['instances:read', 'mcp:invoke', 'realtime:user', 'realtime:session', 'ssh:federate', 'storage:access', 'satellites:fanout', 'net:listen', 'ssh:serve', 'sso:portal', 'users:resolve', 'users:verify', 'users:credential', 'instances:manage', 'databases:resolve', 'docker:federate', 'exposure:read', 'git:provide', 'git:consume']); // `databases:resolve` : `list`/`resolve` bornés aux bases référencées (`satellite.databaseRefs`) par une instance du module exécutée sur le satellite ; `users:*` : identification pontée, bornée aux comptes des instances du satellite (`service-gateway.js`) ; `instances:manage` : `update` seulement ; `git:provide`/`git:consume` : sources de dépôts sur le maître seulement (`UNAVAILABLE` sur satellite) ; `sso:portal` : `ctx.sso` n'existe QUE sur le maître (le module le détecte et signale `SSO_UNAVAILABLE`) ; `ssh:serve` : façade locale au nœud (`ssh-server/`, aucun état global : clé d'hôte et comptes viennent de la config de l'instance) ; fanout : service du maître seulement (absent sur le satellite, qui répond localement)

/**
 * Un module est « délégable » à un satellite si toutes ses `permissions` sont pontées et s'il n'est pas `singleton`.
 * Le manifeste peut aussi se fermer explicitement : `"satellite": { "supported": false }`.
 */
export function delegable(manifest) {
  if (!manifest) return { ok: false, reason: 'MODULE_UNKNOWN' };
  if (manifest.satellite?.supported === false) return { ok: false, reason: 'MODULE_NOT_DELEGABLE' };
  if (manifest.singleton) return { ok: false, reason: 'MODULE_SINGLETON' };
  if ((manifest.permissions ?? []).some((p) => !SATELLITE_BRIDGED.has(p))) return { ok: false, reason: 'MODULE_NEEDS_CORE_SERVICES' };
  return { ok: true, reason: null };
}
