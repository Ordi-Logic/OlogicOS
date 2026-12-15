// Service cœur générique `ctx.instancesIndex` (permission `instances:read`) : index LECTURE SEULE des cibles réseau
// (hôte + ports) des instances de tous les modules chargés. Aucune config brute ni secret n'est exposée ;
// aucune connaissance d'un module précis (clés d'hôte : `targetKey` du manifeste ou heuristique du scheduler).
import { targetKeyOf } from '../events/limiter.js';

const PORT_KEYS = ['port', 'sshPort', 'telnetPort', 'snmpPort', 'ippPort', 'httpsPort'];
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

/**
 * Cibles d'une URI de connexion (`scheme://user:pass@h1:p1,h2:p2/db?…`) : [{ host, ports }], sans rien d'autre de l'URI.
 * Analyse manuelle : `new URL` refuse les autorités multi-hôtes (replica sets).
 */
export function targetsOfUri(uri) {
  if (typeof uri !== 'string') return [];
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(uri.trim());
  if (!m) return [];
  const out = [];
  for (const part of m[1].slice(m[1].lastIndexOf('@') + 1).split(',')) {
    const h = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9._-]+))(?::(\d+))?$/i.exec(part);
    if (!h) continue;
    const port = validPort(Number(h[3]));
    out.push({ host: (h[1] ?? h[2]).toLowerCase(), ports: port ? [port] : [] });
  }
  return out;
}

/**
 * createInstancesIndex({ registry, listInstances, getInstanceAny }) → { list, installedModules }.
 * `getInstanceAny` (déchiffrement) n'est appelé que pour les modules déclarant `targetUriKey`.
 */
export function createInstancesIndex({ registry, listInstances, getInstanceAny = null }) {
  async function targetsOf(inst, manifest) {
    const key = manifest.targetUriKey;
    if (key) {
      try {
        const config = getInstanceAny ? (await getInstanceAny(String(inst.id))).config : inst.config;
        const found = targetsOfUri(config?.[key]);
        if (found.length) return found;
      } catch { /* secret illisible : cible inconnue */ }
      return [{ host: null, ports: [] }];
    }
    return [{ host: targetKeyOf(inst.config, manifest.targetKey), ports: portsOf(inst.config) }];
  }
  const loaded = () => [...registry.entries()].filter(([, e]) => e.status === 'loaded' && e.manifest);
  return {
    /** Modules chargés : [{ moduleId, name, singleton }] (`name` = clé i18n du manifeste). */
    installedModules: () => loaded().map(([moduleId, e]) => ({ moduleId, name: e.manifest.name, singleton: e.manifest.singleton === true })),
    /** [{ moduleId, instanceId, name, enabled, host, ports }] — host en minuscules ou null ; une entrée par hôte d'une URI multi-hôtes. */
    async list({ moduleId } = {}) {
      const out = [];
      for (const [id, e] of loaded()) {
        if (moduleId && id !== moduleId) continue;
        for (const inst of await listInstances({ moduleId: id })) {
          for (const t of await targetsOf(inst, e.manifest)) out.push({ moduleId: id, instanceId: String(inst.id), name: inst.name, enabled: inst.enabled !== false, ...t });
        }
      }
      return out;
    },
  };
}
