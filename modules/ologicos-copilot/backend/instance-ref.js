/**
 * Le modèle met parfois le nom d'une instance dans `instanceId`. Correspondance sur la liste de `ologicos_list_instances`
 * (déjà bornée aux droits de l'utilisateur) : id exact d'abord, sinon nom (casse et accents ignorés) s'il désigne UNE seule instance.
 */
const fold = (v) => String(v ?? '').normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase();

// Outils du cœur dont `instanceId` désigne une instance de module (ailleurs, ce peut être un connecteur).
export const CORE_INSTANCE_TOOLS = new Set(['ologicos_get_instance_status', 'ologicos_get_recent_events', 'core_list_instance_alerts', 'core_configure_instance_alerts']);

export function findInstance(list, value, moduleId = null) {
  if (typeof value !== 'string' || !value) return null;
  const pool = moduleId ? list.filter((i) => i.moduleId === moduleId) : list;
  const exact = pool.find((i) => i.instanceId === value);
  if (exact) return exact;
  const wanted = fold(value);
  const hits = wanted ? pool.filter((i) => fold(i.name) === wanted) : [];
  return hits.length === 1 ? hits[0] : null;
}
