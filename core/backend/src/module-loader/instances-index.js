// Service cœur générique `ctx.instancesIndex` (permission `instances:read`) : index LECTURE SEULE des cibles réseau
// (hôte + ports) des instances de tous les modules chargés. Aucune config brute ni secret n'est exposée ;
// aucune connaissance d'un module précis (clés d'hôte : `targetKey` du manifeste ou heuristique du scheduler).
import { targetKeyOf } from '../events/limiter.js';

const PORT_KEYS = ['port', 'sshPort', 'telnetPort', 'snmpPort'];
const URL_KEYS = ['baseUrl', 'url'];
const DEFAULT_PORT = { 'http:': 80, 'https:': 443 };
const validPort = (n) => (Number.isInteger(n) && n > 0 && n <= 65535 ? n : null);

/** Ports déclarés par la config d'une instance (champs `*port` numériques et port d'une URL), dédoublonnés. */
export function portsOf(config = {}) {
  const out = new Set();
  for (const k of PORT_KEYS) { const p = validPort(Number(config[k])); if (p) out.add(p); }
  for (const k of URL_KEYS) {
    if (typeof config[k] !== 'string') continue;
    try { const u = new URL(config[k]); const p = validPort(Number(u.port) || DEFAULT_PORT[u.protocol]); if (p) out.add(p); } catch { /* URL invalide : ignorée */ }
  }
  return [...out];
}

/** createInstancesIndex({ registry, listInstances }) → { list, installedModules }. */
export function createInstancesIndex({ registry, listInstances }) {
  const loaded = () => [...registry.entries()].filter(([, e]) => e.status === 'loaded' && e.manifest);
  return {
    /** Modules chargés : [{ moduleId, name, singleton }] (`name` = clé i18n du manifeste). */
    installedModules: () => loaded().map(([moduleId, e]) => ({ moduleId, name: e.manifest.name, singleton: e.manifest.singleton === true })),
    /** [{ moduleId, instanceId, name, enabled, host, ports }] — host en minuscules ou null. */
    async list({ moduleId } = {}) {
      const out = [];
      for (const [id, e] of loaded()) {
        if (moduleId && id !== moduleId) continue;
        for (const inst of await listInstances({ moduleId: id })) {
          out.push({ moduleId: id, instanceId: String(inst.id), name: inst.name, enabled: inst.enabled !== false, host: targetKeyOf(inst.config, e.manifest.targetKey), ports: portsOf(inst.config) });
        }
      }
      return out;
    },
  };
}
