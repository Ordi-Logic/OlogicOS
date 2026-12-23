// Registre d'exposition (cœur, agnostique) : un module déclare `exposes[]` dans son manifeste, l'utilisateur active l'exposition
// par instance (opt-in, jamais par défaut) ; tout module « fournisseur » (reverse proxy…) lit l'index via `ctx.exposure`
// (permission `exposure:read`). Aucune config brute ni secret n'est exposée ; aucune connaissance d'un fournisseur précis.
import { targetKeyOf } from '../events/limiter.js';

export const EXPOSURE_EVENT = 'core.exposure.changed';
const PROTOCOLS = new Set(['http', 'https', 'tcp', 'udp']);
const SUBDOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const MIDDLEWARE_RE = /^[A-Za-z][A-Za-z0-9_.@-]{0,60}$/;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$|^[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}$/;
const validPort = (n) => (Number.isInteger(n) && n > 0 && n <= 65535 ? n : null);
const keyOf = (moduleId, instanceId, exposeId) => `${moduleId}:${instanceId}:${exposeId}`;

/** Normalise et valide une intention saisie par l'utilisateur ; lève `{ code: 'INVALID' }` sinon. */
export function normalizeIntent(input = {}) {
  const bad = (field) => Object.assign(new Error(`Champ invalide : ${field}`), { code: 'INVALID', field });
  const out = { enabled: input.enabled === true, subdomain: null, tls: input.tls !== false, middlewares: [], host: null, publicPort: null };
  // `host` : adresse amont saisie quand l'instance n'en porte pas (ex. serveur hébergé par OlogicOS). `publicPort` : port d'écoute TCP/UDP.
  if (input.host != null && input.host !== '') {
    const h = String(input.host).toLowerCase();
    if (!HOST_RE.test(h)) throw bad('host');
    out.host = h;
  }
  if (input.publicPort != null && input.publicPort !== '') {
    out.publicPort = validPort(Number(input.publicPort));
    if (!out.publicPort) throw bad('publicPort');
  }
  if (input.subdomain != null && input.subdomain !== '') {
    const s = String(input.subdomain).toLowerCase();
    if (!SUBDOMAIN_RE.test(s)) throw bad('subdomain');
    out.subdomain = s;
  }
  if (input.middlewares != null) {
    if (!Array.isArray(input.middlewares) || input.middlewares.length > 10 || !input.middlewares.every((m) => typeof m === 'string' && MIDDLEWARE_RE.test(m))) throw bad('middlewares');
    out.middlewares = [...new Set(input.middlewares)];
  }
  return out;
}

/** Store des intentions dans la collection Mongo `core_exposure_intents` (driver natif). */
export function createMongoIntentStore(db) {
  const col = db.collection('core_exposure_intents');
  return {
    list: async () => (await col.find({}).toArray()).map(({ _id, ...rest }) => rest),
    get: async (moduleId, instanceId, exposeId) => { const d = await col.findOne({ _id: keyOf(moduleId, instanceId, exposeId) }); if (!d) return null; const { _id, ...rest } = d; return rest; },
    set: (intent) => col.replaceOne({ _id: keyOf(intent.moduleId, intent.instanceId, intent.exposeId) }, { ...intent, _id: keyOf(intent.moduleId, intent.instanceId, intent.exposeId) }, { upsert: true }),
    remove: (moduleId, instanceId, exposeId) => col.deleteOne({ _id: keyOf(moduleId, instanceId, exposeId) }),
    removeInstance: (moduleId, instanceId) => col.deleteMany({ moduleId, instanceId: String(instanceId) }),
  };
}

/** Store en mémoire (tests, satellites sans base). */
export function createMemoryIntentStore() {
  const m = new Map();
  return {
    list: async () => [...m.values()].map((v) => ({ ...v })),
    get: async (mod, inst, ex) => (m.has(keyOf(mod, inst, ex)) ? { ...m.get(keyOf(mod, inst, ex)) } : null),
    set: async (i) => { m.set(keyOf(i.moduleId, i.instanceId, i.exposeId), { ...i }); },
    remove: async (mod, inst, ex) => { m.delete(keyOf(mod, inst, ex)); },
    removeInstance: async (mod, inst) => { for (const [k, v] of m) if (v.moduleId === mod && v.instanceId === String(inst)) m.delete(k); },
  };
}

/**
 * createExposureService({ registry, listInstances, store, bus }) → { catalog, list, getIntent, setIntent, removeInstance }.
 * - `catalog({ moduleId })` : expositions possibles (instances × `exposes[]`), activées ou non — pour l'UI.
 * - `list()` : seulement les expositions ACTIVES (intention + instance activée) — pour les fournisseurs (`ctx.exposure.list`).
 */
export function createExposureService({ registry, listInstances, store, bus = null }) {
  const loaded = () => [...registry.entries()].filter(([, e]) => e.status === 'loaded' && Array.isArray(e.manifest?.exposes) && e.manifest.exposes.length);

  function resolveTarget(exp, inst, manifest) {
    const cfg = inst.config ?? {};
    if (exp.urlField) {
      // Le protocole réel est celui de l'URL ; identifiants, chemin et requête sont ignorés.
      try {
        const u = new URL(cfg[exp.urlField]);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return { host: null, port: null };
        return { host: u.hostname.replace(/^\[|\]$/g, '') || null, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80), protocol: u.protocol.slice(0, -1) };
      } catch { return { host: null, port: null }; }
    }
    const port = validPort(Number(exp.portField ? cfg[exp.portField] : exp.port));
    const host = exp.hostField ? (typeof cfg[exp.hostField] === 'string' ? cfg[exp.hostField].toLowerCase() : null) : targetKeyOf(cfg, manifest.targetKey);
    return { host: host || null, port };
  }

  async function catalog({ moduleId } = {}) {
    const intents = new Map((await store.list()).map((i) => [keyOf(i.moduleId, i.instanceId, i.exposeId), i]));
    const out = [];
    for (const [id, e] of loaded()) {
      if (moduleId && id !== moduleId) continue;
      for (const inst of await listInstances({ moduleId: id })) {
        for (const exp of e.manifest.exposes) {
          if (!PROTOCOLS.has(exp.protocol)) continue;
          const intent = intents.get(keyOf(id, String(inst.id), exp.id)) ?? {};
          const { host, port, protocol = exp.protocol } = resolveTarget(exp, inst, e.manifest);
          // Port non configuré sur cette instance (ex. site sans HTTPS) : rien à proposer.
          if (exp.portField && !port) continue;
          out.push({
            moduleId: id, instanceId: String(inst.id), instanceName: inst.name, exposeId: exp.id, label: exp.label ?? exp.id,
            protocol, host: intent.host ?? host, hostOverride: intent.host ?? null, publicPort: intent.publicPort ?? null, port, path: exp.path ?? null, healthPath: exp.healthPath ?? null,
            subdomain: intent.subdomain ?? exp.subdomain ?? null, tls: intent.tls !== false, middlewares: intent.middlewares ?? [],
            requested: intent.enabled === true, instanceEnabled: inst.enabled !== false,
          });
        }
      }
    }
    return out;
  }

  return {
    catalog,
    /** Expositions actives, complètes (hôte + port connus). */
    async list(opts) {
      return (await catalog(opts)).filter((x) => x.requested && x.instanceEnabled && x.host && x.port).map(({ requested, instanceEnabled, ...rest }) => ({ ...rest, enabled: true }));
    },
    getIntent: (moduleId, instanceId, exposeId) => store.get(moduleId, String(instanceId), exposeId),
    /** Enregistre l'intention (valide l'`exposeId` contre le manifeste) puis notifie les fournisseurs. */
    async setIntent(moduleId, instanceId, exposeId, input) {
      const entry = registry.get(moduleId);
      if (entry?.status !== 'loaded' || !entry.manifest?.exposes?.some((x) => x.id === exposeId)) throw Object.assign(new Error('Exposition inconnue'), { code: 'NOT_FOUND' });
      const intent = { moduleId, instanceId: String(instanceId), exposeId, ...normalizeIntent(input) };
      await store.set(intent);
      bus?.emit({ type: EXPOSURE_EVENT, severity: 'info', payload: { moduleId, instanceId: intent.instanceId, exposeId, enabled: intent.enabled } });
      return intent;
    },
    /** Suppression d'une instance : ses intentions disparaissent et les fournisseurs se resynchronisent. */
    async removeInstance(moduleId, instanceId) {
      await store.removeInstance(moduleId, String(instanceId));
      bus?.emit({ type: EXPOSURE_EVENT, severity: 'info', payload: { moduleId, instanceId: String(instanceId), removed: true } });
    },
  };
}

/** Façade `ctx.exposure` (lecture seule) pour un module fournisseur. */
export const exposureFacade = (service, bus = null) => ({
  list: (opts) => service.list(opts),
  /** Rappel à chaque changement d'intention ou suppression (maître seulement ; ailleurs, réconciliation périodique). */
  onChange: (fn) => bus?.onAny?.((ev) => { if (ev.type === EXPOSURE_EVENT) fn(ev.payload); }),
});
