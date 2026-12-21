/**
 * Droits sur un stockage. Une politique = { operator, ai }, chacun `none` | `read` | `write`, `none` par défaut.
 * Publication : `serve` = `none` | `read` (jamais `write`), appelant { serve: true, node } d'un module serveur (cf. `nodeOf`).
 * Partage (SMB…) : `share` = `none` | `read` | `write` (plafond par source), appelant { share: true, node, by: <id du module> } (`by` posé par le cœur) ; l'écriture n'est possible que si la source l'autorise.
 * Appelant : { role } pour un humain, { role, ai: true } pour un outil MCP (role null = clé API sans utilisateur).
 * L'IA agissant pour un utilisateur n'a jamais plus que cet utilisateur.
 */
export const LEVELS = ['none', 'read', 'write'];
const rank = (l) => Math.max(0, LEVELS.indexOf(l));
const min = (a, b) => (rank(a) <= rank(b) ? (LEVELS.includes(a) ? a : 'none') : (LEVELS.includes(b) ? b : 'none'));

export function levelFor(caller, policy = {}) {
  if (!caller || typeof caller !== 'object') return 'none';
  // Service de publication (module « serveur ») : jamais d'écriture, seulement les sources explicitement marquées `serve: 'read'`.
  if (caller.serve === true) return policy.serve === 'read' ? 'read' : 'none';
  // Module « partage » (serveur SMB) : plafond par source ; le module restreint ensuite par point de montage.
  // `shareModules` (liste d'ids) : absent = tous (anciennes instances) ; sinon seuls ces modules, identifiés par le cœur (`caller.by`).
  if (caller.share === true) {
    if (Array.isArray(policy.shareModules) && !policy.shareModules.includes(caller.by)) return 'none';
    return LEVELS.includes(policy.share) ? policy.share : 'none';
  }
  const human = caller.role === 'admin' ? 'write' : caller.role === 'operator' ? min(policy.operator, 'write') : 'none';
  if (caller.ai !== true) return human;
  const ai = min(policy.ai, 'write');
  return caller.role === null || caller.role === undefined ? ai : min(human, ai);
}

/** Politiques des sources qui ne sont pas des instances de module (connecteurs système, machines SSH). */
export function createMongoAccessRepo(db) {
  const c = db.collection('system_storage_access');
  return {
    get: async (ref) => c.findOne({ _id: ref }),
    set: async (ref, policy) => { await c.updateOne({ _id: ref }, { $set: { ...policy, updatedAt: new Date() } }, { upsert: true }); },
  };
}
export function createMemoryAccessRepo() {
  const m = new Map();
  return {
    get: async (ref) => (m.has(ref) ? { _id: ref, ...m.get(ref) } : null),
    set: async (ref, policy) => { m.set(ref, { ...policy }); },
  };
}
