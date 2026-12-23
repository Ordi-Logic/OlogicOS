/**
 * Le modèle met parfois le nom d'une instance dans `instanceId`. Correspondance sur la liste de `ologicos_list_instances`
 * (déjà bornée aux droits de l'utilisateur) : id exact d'abord, sinon nom, sinon hostname de la machine (casse et accents ignorés),
 * et seulement s'il désigne UNE seule instance. Un nom porté par plusieurs instances ne retombe pas sur les hostnames.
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
  if (hits.length || !wanted) return hits.length === 1 ? hits[0] : null;
  const hosts = pool.filter((i) => i.hostname && fold(i.hostname) === wanted);
  return hosts.length === 1 ? hosts[0] : null;
}

/**
 * Cibles citées par le routeur → { resolved: instances, ambiguous: [{ term, candidates }], unknown: [terme] }.
 * Un terme ambigu correspond à plusieurs instances (nom exact partagé ou fragment de nom).
 */
export function resolveTargets(list, targets = []) {
  const out = { resolved: [], ambiguous: [], unknown: [] };
  for (const term of targets) {
    const found = findInstance(list, term);
    if (found) { out.resolved.push(found); continue; }
    const wanted = fold(term);
    const candidates = wanted.length >= 3 ? list.filter((i) => fold(i.name).includes(wanted) || fold(i.hostname).includes(wanted)) : [];
    if (candidates.length === 1) out.resolved.push(candidates[0]);
    else if (candidates.length) out.ambiguous.push({ term, candidates });
    else out.unknown.push(term);
  }
  return out;
}
