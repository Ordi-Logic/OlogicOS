import { MASK } from '../crypto/index.js';
import { validateConfig, isSecretField } from './validate.js';
import { fieldsOfSlot, slotFor } from '../vault/slots.js';
import { vaultError } from '../vault/errors.js';
import { delegable } from '../satellites/delegable.js';

const httpError = (statusCode, message, details) => Object.assign(new Error(message), { statusCode, details });
// Champs qui désignent la cible à laquelle les secrets sont envoyés : hôte, port ou URL.
const isTargetField = (f) => !isSecretField(f) && f.type !== 'boolean' && (f.target === true || f.type === 'url' || /(^(host|ip|address|server|endpoint)|port|url)$/i.test(f.key));
const targetValue = (v) => {
  if (typeof v === 'string' && /^https?:\/\//i.test(v)) { try { return new URL(v).origin; } catch { /* comparé tel quel */ } }
  return String(v ?? '');
};
const aadFor = (moduleId, instanceId, key) => `${moduleId}:${instanceId}:${key}`;

/**
 * Logique métier des ModuleInstances : validation contre le manifeste,
 * chiffrement des secrets au repos, masquage dans toute réponse publique.
 */
export function createInstancesService({ instances, crypto, registry, hooks = {}, license = null, vault = null, satellites = null }) {
  const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  /** `vaultBindings` reçu d'un client : objet { slotId: credentialId | null }. */
  function bindingsInput(value) {
    if (value === undefined) return {};
    if (!isPlainObject(value) || Object.values(value).some((v) => v !== null && typeof v !== 'string')) throw httpError(400, 'vaultBindings: objet { slot: id } attendu');
    if (Object.keys(value).length && !vault) throw vaultError(503, 'VAULT_UNAVAILABLE');
    return value;
  }
  const activeBindings = (b) => Object.fromEntries(Object.entries(b).filter(([, v]) => v !== null));
  /** Une entrée ne doit pas disparaître entre sa vérification et l'écriture de la liaison. */
  const withVaultLock = (bindings, fn) => (vault && Object.keys(bindings ?? {}).length ? vault.withLock(fn) : fn());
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

  /** Valeurs de config réservées à une fonctionnalité de licence (`instanceConfig.featureGates`). Jamais appliqué à une instance qu'on ne modifie pas. */
  function assertFeatures(manifest, config) {
    if (!license) return;
    for (const g of manifest.instanceConfig.featureGates ?? []) {
      if (g.values.includes(config?.[g.field]) && !license.hasFeature(g.feature)) {
        throw Object.assign(new Error('LICENSE_FEATURE_REQUIRED'), { statusCode: 402, code: 'LICENSE_FEATURE_REQUIRED', license: { feature: g.feature, edition: license.getStatus().edition } });
      }
    }
  }

  /**
   * Satellite d'exécution (`null` = maître). Assigner exige l'édition Enterprise (fonctionnalité `satellites`), un module délégable et
   * un satellite existant non révoqué. Ne jamais bloquer le retour vers le maître ni l'édition d'une instance déjà déléguée.
   */
  async function checkSatellite(manifest, value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string') throw httpError(400, 'satelliteId: identifiant attendu');
    if (!satellites) throw httpError(409, 'SATELLITES_UNAVAILABLE');
    if (!license?.hasFeature('satellites')) {
      throw Object.assign(new Error('LICENSE_FEATURE_REQUIRED'), { statusCode: 402, code: 'LICENSE_FEATURE_REQUIRED', license: { feature: 'satellites', edition: license?.getStatus().edition ?? 'community' } });
    }
    const d = delegable(manifest);
    if (!d.ok) throw httpError(400, d.reason);
    const sat = await satellites.get(value);
    if (!sat || sat.status === 'revoked') throw httpError(404, 'Satellite introuvable');
    return String(sat._id);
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
      satelliteId: inst.satelliteId ?? null,
      vaultBindings: inst.vaultBindings ?? {},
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
    const vaultBindings = activeBindings(bindingsInput(body.vaultBindings));
    const bound = Object.keys(vaultBindings).length ? await vault.resolveBindings(manifest, vaultBindings) : null;
    const covered = bound ? new Set(Object.keys(vaultBindings).flatMap((s) => fieldsOfSlot(slotFor(manifest, s)))) : null;
    const { config, secrets, errors } = validateConfig(manifest, body.config ?? {}, { allowMissingSecrets: draft, covered });
    if (errors.length) throw httpError(400, 'Configuration invalide', errors);
    if (bound) Object.assign(config, bound.publicValues);
    assertFeatures(manifest, config);
    if (await instances.findByName(moduleId, name)) throw httpError(409, `Une instance « ${name} » existe déjà pour ${moduleId}`);
    checkTags(body.tags);
    const satelliteId = await checkSatellite(manifest, body.satelliteId);
    if (license && !manifest.singleton) await assertQuota();
    return { manifest, name, config, secrets, vaultBindings, satelliteId };
  }

  function create(moduleId, body = {}, user, opts = {}) {
    return withVaultLock(body.vaultBindings, () => createLocked(moduleId, body, user, opts));
  }

  async function createLocked(moduleId, body, user, { draft = false } = {}) {
    const { manifest, name, config, secrets, vaultBindings, satelliteId } = await validateCreate(moduleId, body, { draft });

    return withQuota(manifest, async () => {
    const _id = instances.newId();
    const now = new Date();
    const doc = {
      _id, moduleId, name,
      enabled: draft ? false : body.enabled !== false,
      config,
      satelliteId,
      secrets: encryptSecrets(moduleId, String(_id), secrets),
      ...(Object.keys(vaultBindings).length ? { vaultBindings } : {}),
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

  function update(id, patch = {}) {
    return withVaultLock(patch.vaultBindings, () => updateLocked(id, patch));
  }

  async function updateLocked(id, patch) {
    const inst = await getRaw(id);
    const manifest = manifestOf(inst.moduleId);
    const set = { updatedAt: new Date() };
    const unset = {};
    const changes = bindingsInput(patch.vaultBindings);
    const rebinding = Object.keys(changes).length > 0;
    const bindings = activeBindings({ ...(inst.vaultBindings ?? {}), ...changes });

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
    let movedTo; // nouveau satellite (ou null = maître) si l'exécution change de site
    if (patch.satelliteId !== undefined) {
      const next = await checkSatellite(manifest, patch.satelliteId);
      if ((inst.satelliteId ?? null) !== next) { set.satelliteId = next; movedTo = next; }
    }

    if (patch.config !== undefined || rebinding) {
      for (const s of Object.keys(changes)) if (!slotFor(manifest, s)) throw vaultError(400, 'VAULT_INCOMPATIBLE', { slot: s.slice(0, 40), reason: 'slot' });
      const boundFields = new Set(Object.keys(bindings).flatMap((s) => { const slot = slotFor(manifest, s); return slot ? fieldsOfSlot(slot) : []; }));
      const { config, secrets, clearSecrets, errors } = validateConfig(manifest, patch.config ?? {}, {
        partial: true, existingSecrets: Object.keys(inst.secrets ?? {}), covered: boundFields.size ? boundFields : null,
      });
      // Retour à un identifiant local : les secrets requis du slot détaché doivent être fournis maintenant.
      for (const [s, v] of Object.entries(changes)) {
        if (v !== null || !inst.vaultBindings?.[s]) continue;
        const keys = fieldsOfSlot(slotFor(manifest, s));
        for (const f of manifest.instanceConfig.schema) {
          if (keys.includes(f.key) && f.required && isSecretField(f) && !Object.hasOwn(secrets, f.key)) errors.push(`${f.key}: requis`);
        }
      }
      if (errors.length) throw httpError(400, 'Configuration invalide', errors);
      if (patch.config !== undefined) assertFeatures(manifest, { ...inst.config, ...config });
      if (rebinding) {
        const added = activeBindings(changes);
        const bound = await vault.resolveBindings(manifest, added);
        Object.assign(config, bound.publicValues);
        for (const s of Object.keys(added)) {
          // Les secrets locaux du slot sont remplacés par la référence au coffre.
          for (const k of fieldsOfSlot(slotFor(manifest, s))) if (inst.secrets?.[k]) unset[`secrets.${k}`] = '';
        }
        if (Object.keys(bindings).length) set.vaultBindings = bindings;
        else unset.vaultBindings = '';
      }
      // Un secret stocké ne part jamais vers une nouvelle cible : il faut le ressaisir ou l'effacer.
      const moved = manifest.instanceConfig.schema.some((f) => isTargetField(f) && Object.hasOwn(config, f.key)
        && targetValue(config[f.key]) !== targetValue(inst.config?.[f.key] ?? f.default));
      if (moved) {
        const kept = Object.keys(inst.secrets ?? {}).filter((k) => !Object.hasOwn(secrets, k) && !clearSecrets.includes(k) && !unset[`secrets.${k}`]);
        if (kept.length) throw httpError(400, 'Configuration invalide', kept.map((k) => `${k}: à ressaisir, l'hôte, l'URL ou le port a changé`));
        const unconfirmed = Object.keys(bindings).filter((s) => !Object.hasOwn(changes, s));
        if (unconfirmed.length) throw httpError(400, 'Configuration invalide', unconfirmed.map((s) => `${s}: identifiant du coffre à reconfirmer, l'hôte, l'URL ou le port a changé`));
      }
      for (const [k, v] of Object.entries(config)) set[`config.${k}`] = v;
      for (const [k, v] of Object.entries(encryptSecrets(inst.moduleId, String(inst._id), secrets))) set[`secrets.${k}`] = v;
      for (const k of clearSecrets) unset[`secrets.${k}`] = '';
    }
    const disabling = patch.enabled === false && inst.enabled !== false; // lu avant l'écriture
    const updated = await instances.update(inst._id, { set, unset });
    await hooks.changed?.(String(inst._id));
    if (disabling) await hooks.disabled?.(inst.moduleId, String(inst._id), { satelliteId: inst.satelliteId ?? null });
    if (movedTo !== undefined && inst.satelliteId) await hooks.moved?.(inst.moduleId, String(inst._id), { satelliteId: inst.satelliteId });
    return toPublic(updated);
  }

  /**
   * Change UNIQUEMENT les liaisons au coffre d'une instance existante, pour `user` (admin ou operator).
   * Un non-admin ne peut ni détacher, ni attacher une entrée hors de ses cibles autorisées.
   */
  function setVaultBindings(id, changes, user) {
    if (!vault) return Promise.reject(vaultError(503, 'VAULT_UNAVAILABLE'));
    return vault.withLock(async () => {
      const inst = await getRaw(id);
      const manifest = manifestOf(inst.moduleId);
      const input = bindingsInput(changes);
      const added = activeBindings(input);
      if (user?.role !== 'admin' && Object.keys(added).length !== Object.keys(input).length) throw vaultError(403, 'VAULT_FORBIDDEN');
      if (Object.keys(added).length) {
        const bound = await vault.resolveBindings(manifest, added, { user });
        vault.assertTargets(user, manifest, { ...inst.config, ...bound.values }, bound.entries);
      }
      return updateLocked(id, { vaultBindings: input });
    });
  }

  async function remove(id) {
    const inst = await getRaw(id);
    if (registry.get(inst.moduleId)?.manifest?.singleton) throw httpError(409, `Le module ${inst.moduleId} est à instance unique : suppression interdite`);
    await instances.delete(inst._id);
    await hooks.removed?.(inst.moduleId, String(inst._id), { satelliteId: inst.satelliteId ?? null });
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
    let config = { ...inst.config, ...secrets };
    if (inst.vaultBindings && Object.keys(inst.vaultBindings).length) {
      if (!vault) throw vaultError(503, 'VAULT_UNAVAILABLE');
      config = await vault.resolveInstanceConfig(manifest, inst, config);
    }
    return { ...inst, id: String(inst._id), config, secrets: undefined };
  }

  return {
    create, validateCreate, checkSatellite, update, setVaultBindings, remove, getDecrypted, toPublic,
    get: async (id) => toPublic(await getRaw(id)),
    list: async (filter = {}) => (await instances.list(filter)).map(toPublic),
  };
}
