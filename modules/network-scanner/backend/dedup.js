// Croise les services détectés avec les instances déjà configurées (index cœur `ctx.instancesIndex`, sans secret).
// Pur : aucune E/S. Statuts : `managed` (déjà supervisé) | `ignored` (masqué par un administrateur) | `unmanaged` (nouveau).

export const ignoreKey = (s) => `${s.ip}:${s.port}:${s.targetModuleId}`;

// Signatures dont le port détecté n'est pas un port de gestion de l'instance (web d'un contrôleur géré en SSH/SNMP, RAW 9100 d'une imprimante) : l'hôte suffit.
const HOST_ONLY = new Set(['cisco-wlc', 'printer-jetdirect']);

const norm = (h) => String(h ?? '').trim().toLowerCase();
const shortName = (h) => norm(h).split('.')[0];

/** Vrai si l'hôte d'une instance désigne ce service (IP exacte, FQDN ou nom court du nom d'hôte DNS inverse). */
function sameHost(instHost, service, hostname) {
  const h = norm(instHost);
  if (!h) return false;
  if (h === service.ip) return true;
  const hn = norm(hostname);
  if (!hn) return false;
  return h === hn || (!h.includes('.') && h === shortName(hn)); // FQDN identique, ou nom court d'instance
}

/**
 * `services` : [{ ip, port, targetModuleId, … }] ; `index` : [{ moduleId, instanceId, name, host, ports }] ; `ignored` : Set<ignoreKey>.
 * `hostnames` : Map<ip, hostname DNS>. → services enrichis de { status, managedBy: { instanceId, name } | null }.
 * Une instance sans port connu (cible « hôte seul ») couvre tous les ports du module sur cet hôte.
 */
export function deduplicateWithConfiguredInstances(services, index = [], ignored = new Set(), hostnames = new Map()) {
  return services.map((s) => {
    const inst = index.find((i) => i.moduleId === s.targetModuleId && sameHost(i.host, s, hostnames.get(s.ip)) && (HOST_ONLY.has(s.sigId) || !i.ports?.length || i.ports.includes(s.port)));
    if (inst) return { ...s, status: 'managed', managedBy: { instanceId: inst.instanceId, name: inst.name } };
    if (ignored.has(ignoreKey(s))) return { ...s, status: 'ignored', managedBy: null };
    return { ...s, status: 'unmanaged', managedBy: null };
  });
}
