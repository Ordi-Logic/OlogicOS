// Registre d'exposition (cœur, agnostique) : un module déclare `exposes[]` dans son manifeste, l'utilisateur active l'exposition
// par instance (opt-in, jamais par défaut) ; tout module « fournisseur » (reverse proxy…) lit l'index via `ctx.exposure`
// (permission `exposure:read`). Aucune config brute ni secret n'est exposée ; aucune connaissance d'un fournisseur précis.
import { executionNodes } from '../cluster/placement.js';
import { targetKeyOf } from '../events/limiter.js';

export const EXPOSURE_EVENT = 'core.exposure.changed';
const PROTOCOLS = new Set(['http', 'https', 'tcp', 'udp']);
const SUBDOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const MIDDLEWARE_RE = /^[A-Za-z][A-Za-z0-9_.@-]{0,60}$/;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$|^[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}$/;
const ITEM_RE = /^[A-Za-z0-9_-]{1,40}$/;
const validPort = (n) => (Number.isInteger(n) && n > 0 && n <= 65535 ? n : null);
const keyOf = (moduleId, instanceId, exposeId) => `${moduleId}:${instanceId}:${exposeId}`;

/**
 * Interface web du cœur, proposée comme les autres services (id de module réservé `core`, aucune instance en base).
 * Adresse amont : celle du maître (`nodeAddress`) ; indevinable en Docker, l'administrateur la saisit alors.
 */
export const CORE_EXPOSURE = Object.freeze({ moduleId: 'core', instanceId: 'ologicos', instanceName: 'OlogicOS', exposeId: 'ui' });

/** Normalise et valide une intention saisie par l'utilisateur ; lève `{ code: 'INVALID' }` sinon. */
export function normalizeIntent(input = {}) {
  const bad = (field) => Object.assign(new Error(`Champ invalide : ${field}`), { code: 'INVALID', field });
  const out = { enabled: input.enabled === true, subdomain: null, domain: null, tls: input.tls !== false, middlewares: [], host: null, publicPort: null };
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
  // Domaine choisi parmi ceux du fournisseur de reverse proxy (il refuse un domaine qu'il ne connaît pas).
  if (input.domain != null && input.domain !== '') {
    const dom = String(input.domain).toLowerCase();
    if (!HOST_RE.test(dom) || dom.includes(':')) throw bad('domain');
    out.domain = dom;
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
 * - `list()` : seulement les expositions ACTIVES (intention + instance activée + port) — pour les fournisseurs (`ctx.exposure.list`).
 */
export function createExposureService({ registry, listInstances, store, bus = null, corePort = null, nodeAddress = async () => null }) {
  const loaded = () => [...registry.entries()].filter(([, e]) => e.status === 'loaded' && Array.isArray(e.manifest?.exposes) && e.manifest.exposes.length);

  /**
   * Service écouté par OlogicOS lui-même : adresse d'écoute si elle est précise, sinon celle de chaque nœud qui exécute
   * l'instance (réplication : plusieurs). Un nœud sans adresse connue est omis ; `nodeCount` permet de le signaler.
   */
  async function nodeTargets(exp, inst) {
    const bind = String(inst.config?.[exp.bindField] ?? '').trim().toLowerCase();
    if (bind && !['0.0.0.0', '::', '*'].includes(bind)) return { hosts: [bind], nodeCount: 1 };
    const nodes = executionNodes(inst);
    const found = await Promise.all(nodes.map((n) => nodeAddress(n)));
    return { hosts: [...new Set(found.filter(Boolean))], nodeCount: nodes.length };
  }

  /** Éléments d'une exposition `dynamic` (ex. un par projet hébergé) ; un module défaillant n'en propose aucun. */
  async function dynamicItems(entry, inst) {
    try {
      const items = await entry.handlers?.exposures?.(inst);
      return (Array.isArray(items) ? items : []).filter((i) => i && ITEM_RE.test(i.id)).slice(0, 100);
    } catch { return []; }
  }

  async function resolveTarget(exp, inst, manifest) {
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
    if (exp.hostFrom === 'node') {
      const { hosts, nodeCount } = await nodeTargets(exp, inst);
      return { host: hosts[0] ?? null, hosts, nodeCount, port };
    }
    let host;
    if (exp.hostField) host = typeof cfg[exp.hostField] === 'string' ? cfg[exp.hostField].toLowerCase() : null;
    else host = targetKeyOf(cfg, manifest.targetKey);
    return { host: host || null, port };
  }

  /** Champs d'une entrée issus de l'intention de l'utilisateur, avec les valeurs par défaut du manifeste. */
  const fromIntent = (intent, { host, hosts = host ? [host] : [], nodeCount = 1, subdomain }) => ({
    // Une adresse saisie prime et désactive la répartition entre nœuds.
    host: intent.host ?? host, hosts: intent.host ? [intent.host] : hosts, nodeCount: intent.host ? 1 : nodeCount, hostOverride: intent.host ?? null, publicPort: intent.publicPort ?? null,
    subdomain: intent.subdomain ?? subdomain, domain: intent.domain ?? null, tls: intent.tls !== false, middlewares: intent.middlewares ?? [], requested: intent.enabled === true,
  });
  const isCore = (moduleId, instanceId, exposeId) => !!corePort && moduleId === CORE_EXPOSURE.moduleId && instanceId === CORE_EXPOSURE.instanceId && exposeId === CORE_EXPOSURE.exposeId;

  async function catalog({ moduleId } = {}) {
    const intents = new Map((await store.list()).map((i) => [keyOf(i.moduleId, i.instanceId, i.exposeId), i]));
    const out = [];
    if (corePort && (!moduleId || moduleId === CORE_EXPOSURE.moduleId)) {
      const intent = intents.get(keyOf(CORE_EXPOSURE.moduleId, CORE_EXPOSURE.instanceId, CORE_EXPOSURE.exposeId)) ?? {};
      out.push({ ...CORE_EXPOSURE, label: 'OlogicOS', protocol: 'http', port: corePort, path: null, healthPath: '/api/health', ...fromIntent(intent, { host: await nodeAddress(null), subdomain: 'ologicos' }), instanceEnabled: true });
    }
    for (const [id, e] of loaded()) {
      if (moduleId && id !== moduleId) continue;
      for (const inst of await listInstances({ moduleId: id })) {
        for (const exp of e.manifest.exposes) {
          if (!PROTOCOLS.has(exp.protocol)) continue;
          if (exp.dynamic) {
            for (const item of await dynamicItems(e, inst)) {
              const port = validPort(Number(item.port));
              if (!port) continue;
              const host = typeof item.host === 'string' && HOST_RE.test(item.host.toLowerCase()) ? item.host.toLowerCase() : null;
              const sub = SUBDOMAIN_RE.test(item.subdomain ?? '') ? item.subdomain : null;
              out.push({
                moduleId: id, instanceId: String(inst.id), instanceName: inst.name, exposeId: item.id, label: String(item.label ?? item.id).slice(0, 80),
                protocol: exp.protocol, port, path: exp.path ?? null, healthPath: exp.healthPath ?? null,
                ...fromIntent(intents.get(keyOf(id, String(inst.id), item.id)) ?? {}, { host, subdomain: sub }), instanceEnabled: inst.enabled !== false,
              });
            }
            continue;
          }
          const intent = intents.get(keyOf(id, String(inst.id), exp.id)) ?? {};
          const { port, protocol = exp.protocol, ...target } = await resolveTarget(exp, inst, e.manifest);
          // Port non configuré sur cette instance (ex. site sans HTTPS) : rien à proposer.
          if (exp.portField && !port) continue;
          out.push({
            moduleId: id, instanceId: String(inst.id), instanceName: inst.name, exposeId: exp.id, label: exp.label ?? exp.id,
            protocol, port, path: exp.path ?? null, healthPath: exp.healthPath ?? null,
            ...fromIntent(intent, { ...target, subdomain: exp.subdomain ?? null }), instanceEnabled: inst.enabled !== false,
          });
        }
      }
    }
    return out;
  }

  return {
    catalog,
    /** Expositions actives au port connu. `host` peut être `null` (adresse introuvable) : le fournisseur le signale. */
    async list(opts) {
      return (await catalog(opts)).filter((x) => x.requested && x.instanceEnabled && x.port).map(({ requested, instanceEnabled, ...rest }) => ({ ...rest, enabled: true }));
    },
    getIntent: (moduleId, instanceId, exposeId) => store.get(moduleId, String(instanceId), exposeId),
    /** Enregistre l'intention (valide l'`exposeId` contre le manifeste) puis notifie les fournisseurs. */
    async setIntent(moduleId, instanceId, exposeId, input) {
      const entry = registry.get(moduleId);
      const declared = entry?.status === 'loaded' ? entry.manifest?.exposes ?? [] : [];
      let known = isCore(moduleId, String(instanceId), exposeId) || declared.some((x) => !x.dynamic && x.id === exposeId);
      if (!known && declared.some((x) => x.dynamic)) {
        const inst = (await listInstances({ moduleId })).find((i) => String(i.id) === String(instanceId));
        known = !!inst && (await dynamicItems(entry, inst)).some((i) => i.id === exposeId);
      }
      if (!known) throw Object.assign(new Error('Exposition inconnue'), { code: 'NOT_FOUND' });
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
