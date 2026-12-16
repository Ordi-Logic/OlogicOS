import { MASK } from '../crypto/index.js';
import { validateConfig, isSecretField } from './validate.js';

const httpError = (statusCode, message, details) => Object.assign(new Error(message), { statusCode, details });
// Champs qui désignent la cible à laquelle les secrets sont envoyés : hôte, port ou URL.
const isTargetField = (f) => !isSecretField(f) && f.type !== 'boolean' && (f.type === 'url' || /(^(host|ip|address|server|endpoint)|port|url)$/i.test(f.key));
const targetValue = (v) => {
  if (typeof v === 'string' && /^https?:\/\//i.test(v)) { try { return new URL(v).origin; } catch { /* comparé tel quel */ } }
  return String(v ?? '');
};
const aadFor = (moduleId, instanceId, key) => `${moduleId}:${instanceId}:${key}`;

/**
 * Logique métier des ModuleInstances : validation contre le manifeste,
 * chiffrement des secrets au repos, masquage dans toute réponse publique.
 */
export function createInstancesService({ instances, crypto, registry, hooks = {}, license = null }) {
  // Quota de licence : sérialise « vérifier + insérer » pour qu'une rafale de créations ne dépasse pas le plafond.
  let quotaChain = Promise.resolve();
  const withQuota = (manifest, fn) => {
    if (!license || manifest?.singleton) return fn();
    const run = quotaChain.then(async () => { await assertQuota(); return fn(); });
    quotaChain = run.catch(() => {});
    return run;
  };
  async function assertQuota() {
    const q = await license.canAddInstance();
    if (!q.ok) {
      throw Object.assign(new Error('LICENSE_INSTANCE_LIMIT_REACHED'), {
        statusCode: 402, code: 'LICENSE_INSTANCE_LIMIT_REACHED', license: { limit: q.limit, current: q.current, edition: q.edition, state: q.state },
      });
    }
  }

  const manifestOf = (moduleId, { requireLoaded = true } = {}) => {
    const entry = registry.get(moduleId);
    if (!entry) throw httpError(404, `Module inconnu : ${moduleId}`);
    if (requireLoaded && entry.status !== 'loaded') throw httpError(409, `Module ${moduleId} indisponible (${entry.status})`);
    return entry.manifest;
  };

  /** Représentation publique : jamais de chiffré, secrets masqués. */
  function toPublic(inst) {
    const config = { ...inst.config };
    for (const k of Object.keys(inst.secrets ?? {})) config[k] = MASK;
    return {
      id: String(inst._id),
      moduleId: inst.moduleId,
      name: inst.name,
      enabled: inst.enabled,
      config,
      status: inst.status,
      lastSeenAt: inst.lastSeenAt,
      tags: inst.tags,
      alertPolicies: inst.alertPolicies ?? {},
      createdAt: inst.createdAt,
      updatedAt: inst.updatedAt,
    };
  }

  const checkName = (name) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 100) throw httpError(400, 'name: chaîne de 1 à 100 caractères requise');
    return name.trim();
  };
  const checkTags = (tags = []) => {
    if (!Array.isArray(tags) || tags.some((t) => typeof t !== 'string' || t.length > 40) || tags.length > 20) {
      throw httpError(400, 'tags: tableau de 20 chaînes (40 car. max) attendu');
    }
    return tags;
  };

  function encryptSecrets(moduleId, id, plain) {
    const out = {};
    for (const [k, v] of Object.entries(plain)) out[k] = crypto.encrypt(v, aadFor(moduleId, id, k));
    return out;
  }

  /** `draft` : secrets requis non fournis tolérés, l'instance est forcée désactivée (l'humain complète les secrets dans l'UI). */
  /** Toutes les validations de création SANS rien écrire (ni consommer de quota) : sert aussi de test à blanc avant approbation. */
  async function validateCreate(moduleId, body = {}, { draft = false } = {}) {
    const manifest = manifestOf(moduleId);
    const name = checkName(body.name);
    if (manifest.singleton && (await instances.list({ moduleId })).length) throw httpError(409, `Le module ${moduleId} est à instance unique`);
    const { config, secrets, errors } = validateConfig(manifest, body.config ?? {}, { allowMissingSecrets: draft });
    if (errors.length) throw httpError(400, 'Configuration invalide', errors);
    if (await instances.findByName(moduleId, name)) throw httpError(409, `Une instance « ${name} » existe déjà pour ${moduleId}`);
    checkTags(body.tags);
    if (license && !manifest.singleton) await assertQuota();
    return { manifest, name, config, secrets };
  }

  async function create(moduleId, body = {}, user, { draft = false } = {}) {
    const { manifest, name, config, secrets } = await validateCreate(moduleId, body, { draft });

    return withQuota(manifest, async () => {
    const _id = instances.newId();
    const now = new Date();
    const doc = {
      _id, moduleId, name,
      enabled: draft ? false : body.enabled !== false,
      config,
      secrets: encryptSecrets(moduleId, String(_id), secrets),
      status: 'unknown', lastSeenAt: null,
      tags: checkTags(body.tags),
      createdBy: user ? String(user._id) : null,
      createdAt: now, updatedAt: now,
    };
    await instances.insert(doc);
    await hooks.changed?.(String(_id));
    return toPublic(doc);
    });
  }

  async function getRaw(id) {
    const inst = await instances.findById(id);
    if (!inst) throw httpError(404, 'Instance introuvable');
    return inst;
  }

  async function update(id, patch = {}) {
    const inst = await getRaw(id);
    const manifest = manifestOf(inst.moduleId);
    const set = { updatedAt: new Date() };
    const unset = {};

    if (patch.name !== undefined) {
      const name = checkName(patch.name);
      const other = await instances.findByName(inst.moduleId, name);
      if (other && String(other._id) !== String(inst._id)) throw httpError(409, `Une instance « ${name} » existe déjà`);
      set.name = name;
    }
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') throw httpError(400, 'enabled: booléen attendu');
      // Réactiver une instance consomme du quota ; la désactiver n'est jamais bloquée.
      if (patch.enabled && inst.enabled === false && license && !manifest.singleton) await assertQuota();
      set.enabled = patch.enabled;
    }
    if (patch.tags !== undefined) set.tags = checkTags(patch.tags);

    if (patch.config !== undefined) {
      const { config, secrets, clearSecrets, errors } = validateConfig(manifest, patch.config, {
        partial: true, existingSecrets: Object.keys(inst.secrets ?? {}),
      });
      if (errors.length) throw httpError(400, 'Configuration invalide', errors);
      // Un secret stocké ne part jamais vers une nouvelle cible : il faut le ressaisir ou l'effacer.
      const moved = manifest.instanceConfig.schema.some((f) => isTargetField(f) && Object.hasOwn(config, f.key)
        && targetValue(config[f.key]) !== targetValue(inst.config?.[f.key] ?? f.default));
      if (moved) {
        const kept = Object.keys(inst.secrets ?? {}).filter((k) => !Object.hasOwn(secrets, k) && !clearSecrets.includes(k));
        if (kept.length) throw httpError(400, 'Configuration invalide', kept.map((k) => `${k}: à ressaisir, l'hôte, l'URL ou le port a changé`));
      }
      for (const [k, v] of Object.entries(config)) set[`config.${k}`] = v;
      for (const [k, v] of Object.entries(encryptSecrets(inst.moduleId, String(inst._id), secrets))) set[`secrets.${k}`] = v;
      for (const k of clearSecrets) unset[`secrets.${k}`] = '';
    }
    const disabling = patch.enabled === false && inst.enabled !== false; // lu avant l'écriture
    const updated = await instances.update(inst._id, { set, unset });
    await hooks.changed?.(String(inst._id));
    if (disabling) await hooks.disabled?.(inst.moduleId, String(inst._id));
    return toPublic(updated);
  }

  async function remove(id) {
    const inst = await getRaw(id);
    if (registry.get(inst.moduleId)?.manifest?.singleton) throw httpError(409, `Le module ${inst.moduleId} est à instance unique : suppression interdite`);
    await instances.delete(inst._id);
    await hooks.removed?.(inst.moduleId, String(inst._id));
    return { ok: true, moduleId: inst.moduleId, instanceId: String(inst._id) };
  }

  /**
   * Instance avec secrets déchiffrés — USAGE BACKEND UNIQUEMENT (jobs, handlers MCP).
   * `moduleId` impose l'appartenance : un module ne lit jamais l'instance d'un autre.
   */
  async function getDecrypted(id, moduleId) {
    const inst = await instances.findById(id).catch(() => null);
    if (!inst || (moduleId && inst.moduleId !== moduleId)) throw httpError(404, 'Instance introuvable');
    const manifest = manifestOf(inst.moduleId, { requireLoaded: false });
    const secrets = {};
    for (const f of manifest.instanceConfig.schema.filter(isSecretField)) {
      if (inst.secrets?.[f.key]) secrets[f.key] = crypto.decrypt(inst.secrets[f.key], aadFor(inst.moduleId, String(inst._id), f.key));
    }
    return { ...inst, id: String(inst._id), config: { ...inst.config, ...secrets }, secrets: undefined };
  }

  return {
    create, validateCreate, update, remove, getDecrypted, toPublic,
    get: async (id) => toPublic(await getRaw(id)),
    list: async (filter = {}) => (await instances.list(filter)).map(toPublic),
  };
}
