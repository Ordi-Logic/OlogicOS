import { MASK } from '../crypto/index.js';
import { validateConfig, isSecretField } from './validate.js';
import { fieldsOfSlot, slotFor } from '../vault/slots.js';
import { vaultError } from '../vault/errors.js';
import { delegable } from '../satellites/delegable.js';
import { canSee, isVisibility } from '../auth/ownership.js';
import { canAccessModule } from '../auth/access.js';
import { executionNodes, missingNodes, normalizePlacement, pickActive, nodesOf, placementOf } from '../cluster/placement.js';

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
export function createInstancesService({ instances, crypto, registry, hooks = {}, license = null, vault = null, satellites = null, isNodeOnline = () => false, log = console }) {
  /** Deux requêtes simultanées passent la vérification du nom : l'index unique (moduleId, name) tranche, en 409 et non en 500. */
  const nameTaken = (name) => (e) => { throw e?.code === 11000 ? httpError(409, `Une instance « ${name} » existe déjà`) : e; };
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
  const isQuotaFree = (manifest) => Boolean(manifest?.singleton || manifest?.quotaExempt);
  // Quota de licence : sérialise « vérifier + insérer » pour qu'une rafale de créations ne dépasse pas le plafond.
  let quotaChain = Promise.resolve();
  const withQuota = (manifest, fn) => {
    if (!license || isQuotaFree(manifest)) return fn();
    const run = quotaChain.then(async () => { await assertQuota(manifest); return fn(); });
    quotaChain = run.catch(() => {});
    return run;
  };
  /** Manifeste `instanceQuota` : plafond propre au module en Community, hors du quota général. */
  async function moduleQuota(manifest) {
    const { edition, state } = license.getStatus();
    const limit = manifest.instanceQuota.communityLimit;
    const current = (await instances.list({ moduleId: manifest.id })).filter((i) => i.enabled !== false).length;
    return { ok: edition !== 'community' || current < limit, limit, current, edition, state };
  }
  async function assertQuota(manifest) {
    const q = manifest?.instanceQuota ? await moduleQuota(manifest) : await license.canAddInstance();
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
  async function checkSatellite(manifest, value, keep = []) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string') throw httpError(400, 'satelliteId: identifiant attendu');
    // Un nœud qui porte déjà l'instance (même hors ligne, révoqué ou disparu) ne bloque jamais une modification de placement.
    if (keep.includes(value)) return value;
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

  /**
   * Placement multi-nœuds (cluster). Retourne `{ placement, satelliteId }` à écrire : `placement` null = mono-nœud historique.
   * `single` retombe sur `checkSatellite` (licence `satellites`) ; failover/réplication exigent en plus la licence `cluster`
   * et un mode déclaré par le module (`satellite.placement.modes`).
   */
  async function checkPlacement(manifest, input, keep = []) {
    const { placement, error } = await normalizePlacement(input, {
      modes: ['single', ...(manifest.satellite?.placement?.modes ?? [])],
      resolveNode: async (id) => { if (keep.includes(id)) return true; const sat = await satellites?.get(id).catch(() => null); return Boolean(sat && sat.status !== 'revoked'); },
    });
    if (error) throw httpError(error === 'SATELLITE_NOT_FOUND' ? 404 : 400, error);
    if (!placement) return { placement: null, satelliteId: null };
    if (placement.mode === 'single') return { placement: null, satelliteId: await checkSatellite(manifest, placement.nodes[0], keep) };
    if (!license?.hasFeature('cluster')) {
      throw Object.assign(new Error('LICENSE_FEATURE_REQUIRED'), { statusCode: 402, code: 'LICENSE_FEATURE_REQUIRED', license: { feature: 'cluster', edition: license?.getStatus().edition ?? 'community' } });
    }
    for (const n of placement.nodes) if (n !== null) await checkSatellite(manifest, n, keep); // licence « satellites », module délégable, satellite non révoqué
    return { placement, satelliteId: pickActive(placement.nodes, isNodeOnline) };
  }

  /**
   * Cohérence source de fichiers / nœuds : une instance en placement multi-nœuds dont un champ `storageSource` désigne une source
   * (`<module>:<instanceId>`) exige que la source soit disponible (son propre placement) sur TOUS ses nœuds. Mono-nœud : inchangé.
   */
  /** Références de sources d'un champ : `storageSource` = une référence ; `storageSources` = liste JSON d'objets portant une clé `source`. */
  const storageRefs = (f, config) => {
    const v = config?.[f.key];
    if (f.storageSource) return [String(v ?? '')];
    if (!f.storageSources) return [];
    try { const a = JSON.parse(String(v ?? '[]')); return Array.isArray(a) ? a.map((m) => String(m?.source ?? '')) : []; } catch { return []; }
  };
  const isSourceField = (x) => x.storageSource || x.storageSources;
  async function assertSourceOnNodes(manifest, config, nodes) {
    for (const f of manifest.instanceConfig.schema.filter(isSourceField)) {
      for (const ref of new Set(storageRefs(f, config))) {
        const at = ref.indexOf(':');
        if (at < 1) continue;
        const src = await instances.findById(ref.slice(at + 1)).catch(() => null);
        if (!src || src.moduleId !== ref.slice(0, at)) continue; // source inconnue / non gérée ici (système, SSH) : vérifiée à l'exécution
        const missing = missingNodes(nodes, placementOf(src).nodes);
        if (missing.length) throw httpError(400, 'SOURCE_NOT_ON_NODES', { field: f.key, nodes: missing.map((n) => n ?? 'master') });
      }
    }
  }
  /** Réduire les nœuds d'une source ne doit pas laisser un consommateur multi-nœuds sans accès. */
  async function assertConsumersCovered(inst, nextNodes) {
    const ref = `${inst.moduleId}:${String(inst._id)}`;
    for (const c of await instances.list({})) {
      const cm = registry.get(c.moduleId)?.manifest;
      if (!cm || placementOf(c).mode === 'single') continue;
      for (const f of cm.instanceConfig.schema.filter(isSourceField)) {
        if (!storageRefs(f, c.config).includes(ref)) continue;
        const missing = missingNodes(placementOf(c).nodes, nextNodes);
        if (missing.length) throw httpError(409, 'SOURCE_IN_USE_ON_NODES', { instance: c.name, nodes: missing.map((n) => n ?? 'master') });
      }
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
      satelliteId: inst.satelliteId ?? null,
      placement: placementOf(inst),
      placementState: inst.placementState ?? {},
      vaultBindings: inst.vaultBindings ?? {},
      ownerId: inst.ownerId ?? null,
      visibility: inst.visibility === 'private' ? 'private' : 'shared',
      alertPolicies: inst.alertPolicies ?? {},
      createdAt: inst.createdAt,
      updatedAt: inst.updatedAt,
    };
  }

  const checkName = (name) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 100) throw httpError(400, 'name: chaîne de 1 à 100 caractères requise');
    return name.trim();
  };
  /** `visibility` reçue d'un client : `private` | `shared` (absente = défaut de l'appelant). */
  const visibilityInput = (v) => {
    if (v !== undefined && !isVisibility(v)) throw httpError(400, 'visibility: "private" ou "shared" attendu');
    return v;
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

  /** Champs `instanceRef` : un utilisateur ne peut désigner qu'un hôte fédéré qu'il voit (le module l'utilisera sans contexte utilisateur). */
  async function assertRefs(manifest, config, user, previous = {}) {
    for (const f of manifest.instanceConfig.schema) {
      const value = config[f.key];
      if (!f.instanceRef || value === undefined || value === '' || value === previous[f.key]) continue;
      const target = await instances.findById(String(value)).catch(() => null);
      const federated = target && f.instanceRef.some((kind) => registry.get(target.moduleId)?.manifest?.federation?.[kind]);
      if (!federated || (user && (!canAccessModule(user, target.moduleId) || !canSee(user, target)))) throw httpError(400, 'Configuration invalide', [`${f.key}: hôte introuvable`]);
    }
  }

  /** `draft` : secrets requis non fournis tolérés, l'instance est forcée désactivée (l'humain complète les secrets dans l'UI). */
  /** Toutes les validations de création SANS rien écrire (ni consommer de quota) : sert aussi de test à blanc avant approbation. */
  async function validateCreate(moduleId, body = {}, { draft = false, user = null } = {}) {
    const manifest = manifestOf(moduleId);
    const name = checkName(body.name);
    if (manifest.singleton && (await instances.list({ moduleId })).length) throw httpError(409, `Le module ${moduleId} est à instance unique`);
    const vaultBindings = activeBindings(bindingsInput(body.vaultBindings));
    const bound = Object.keys(vaultBindings).length ? await vault.resolveBindings(manifest, vaultBindings, { user }) : null;
    const covered = bound ? new Set(Object.keys(vaultBindings).flatMap((s) => fieldsOfSlot(slotFor(manifest, s)))) : null;
    const { config, secrets, errors } = validateConfig(manifest, body.config ?? {}, { allowMissingSecrets: draft, covered });
    if (errors.length) throw httpError(400, 'Configuration invalide', errors);
    if (bound) Object.assign(config, bound.publicValues);
    if (bound && user) vault.assertTargets(user, manifest, { ...config, ...bound.values }, bound.entries);
    assertFeatures(manifest, config);
    await assertRefs(manifest, config, user);
    visibilityInput(body.visibility);
    if (await instances.findByName(moduleId, name)) throw httpError(409, `Une instance « ${name} » existe déjà pour ${moduleId}`);
    checkTags(body.tags);
    const { placement, satelliteId } = body.placement !== undefined ? await checkPlacement(manifest, body.placement) : { placement: null, satelliteId: await checkSatellite(manifest, body.satelliteId) };
    if (placement && placement.mode !== 'single') await assertSourceOnNodes(manifest, config, placement.nodes);
    if (license && !isQuotaFree(manifest)) await assertQuota(manifest);
    return { manifest, name, config, secrets, vaultBindings, satelliteId, placement };
  }

  function create(moduleId, body = {}, user, opts = {}) {
    return withVaultLock(body.vaultBindings, () => createLocked(moduleId, body, user, opts));
  }

  async function createLocked(moduleId, body, user, { draft = false } = {}) {
    const { manifest, name, config, secrets, vaultBindings, satelliteId, placement } = await validateCreate(moduleId, body, { draft, user });

    return withQuota(manifest, async () => {
    const _id = instances.newId();
    const now = new Date();
    const doc = {
      _id, moduleId, name,
      enabled: draft ? false : body.enabled !== false,
      config,
      satelliteId,
      ...(placement ? { placement } : {}),
      secrets: encryptSecrets(moduleId, String(_id), secrets),
      ...(Object.keys(vaultBindings).length ? { vaultBindings } : {}),
      status: 'unknown', lastSeenAt: null,
      tags: checkTags(body.tags),
      createdBy: user ? String(user._id) : null,
      ownerId: user ? String(user._id) : null,
      visibility: visibilityInput(body.visibility) ?? 'shared', // défaut : partagé (modifiable à la création)
      createdAt: now, updatedAt: now,
    };
    await instances.insert(doc).catch(nameTaken(name));
    await hooks.changed?.(String(_id));
    return toPublic(doc);
    });
  }

  async function getRaw(id) {
    const inst = await instances.findById(id);
    if (!inst) throw httpError(404, 'Instance introuvable');
    return inst;
  }

  function update(id, patch = {}, user = null) {
    return withVaultLock(patch.vaultBindings, () => updateLocked(id, patch, user));
  }

  async function updateLocked(id, patch, user = null) {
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
      if (patch.enabled && inst.enabled === false && license && !isQuotaFree(manifest)) await assertQuota(manifest);
      set.enabled = patch.enabled;
    }
    if (patch.tags !== undefined) set.tags = checkTags(patch.tags);
    if (patch.visibility !== undefined) set.visibility = visibilityInput(patch.visibility);
    let movedTo; // nouveau satellite (ou null = maître) si l'exécution change de site
    let leftNodes = []; // nœuds qui ne portent plus l'instance : libèrent connexions et état
    if (patch.placement !== undefined || patch.satelliteId !== undefined) {
      const before = new Set(placementOf(inst).nodes);
      // `satelliteId` seul (API historique) = placement mono-nœud ; `placement` prime.
      const keep = [...before].filter((n) => n !== null);
      const next = patch.placement !== undefined ? await checkPlacement(manifest, patch.placement, keep) : { placement: null, satelliteId: await checkSatellite(manifest, patch.satelliteId, keep) };
      if (next.placement) set.placement = next.placement; else if (inst.placement) unset.placement = '';
      const after = new Set(next.placement ? next.placement.nodes : [next.satelliteId]);
      leftNodes = [...before].filter((n) => n !== null && !after.has(n));
      if ((inst.satelliteId ?? null) !== next.satelliteId) { set.satelliteId = next.satelliteId; movedTo = next.satelliteId; }
      if (inst.placementState && !next.placement) unset.placementState = '';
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
      await assertRefs(manifest, config, user, inst.config);
      if (rebinding) {
        const added = activeBindings(changes);
        const bound = await vault.resolveBindings(manifest, added, { user });
        if (user) vault.assertTargets(user, manifest, { ...inst.config, ...config, ...bound.values }, bound.entries);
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
    if (patch.placement !== undefined || patch.satelliteId !== undefined || patch.config !== undefined) {
      const cfg = { ...inst.config };
      for (const [k, v] of Object.entries(set)) if (k.startsWith('config.')) cfg[k.slice(7)] = v;
      const nextPlacement = set.placement ?? (unset.placement !== undefined ? null : inst.placement);
      const nextNodes = nextPlacement?.nodes ?? [set.satelliteId !== undefined ? set.satelliteId : (inst.satelliteId ?? null)];
      if (nextPlacement && nextPlacement.mode !== 'single') await assertSourceOnNodes(manifest, cfg, nextNodes);
      if (patch.placement !== undefined || patch.satelliteId !== undefined) await assertConsumersCovered(inst, nextNodes);
    }
    const disabling = patch.enabled === false && inst.enabled !== false; // lu avant l'écriture
    const ranOn = executionNodes(inst); // lu avant l'écriture, comme `disabling`
    const updated = await instances.update(inst._id, { set, unset }).catch(nameTaken(set.name ?? inst.name));
    await hooks.changed?.(String(inst._id));
    if (disabling) {
      for (const n of nodesOf(inst)) await hooks.disabled?.(inst.moduleId, String(inst._id), { satelliteId: n });
    }
    const released = new Set(leftNodes);
    if (movedTo !== undefined && inst.satelliteId && !executionNodes(updated).includes(String(inst.satelliteId))) released.add(String(inst.satelliteId));
    // Nœuds qui exécutaient l'instance et ne l'exécutent plus, maître (`null`) compris.
    const running = executionNodes(updated);
    for (const n of ranOn) if (!running.includes(n)) released.add(n);
    for (const n of released) await hooks.moved?.(inst.moduleId, String(inst._id), { satelliteId: n });
    return toPublic(updated);
  }

  /**
   * Retire un satellite de toutes les instances qui l'utilisent (suppression du satellite) : une instance mono-nœud revient sur le
   * maître, un placement multi-nœuds perd ce nœud (et redevient mono-nœud s'il n'en reste qu'un). Retourne le nombre d'instances touchées.
   */
  async function detachSatellite(satId) {
    const id = String(satId);
    let count = 0;
    for (const inst of await instances.list({})) {
      if (!nodesOf(inst).includes(id) && String(inst.satelliteId ?? '') !== id) continue;
      const rest = nodesOf(inst).filter((n) => n !== id);
      const set = { updatedAt: new Date() }; const unset = {};
      if (inst.placement && rest.length >= 2) { set.placement = { ...inst.placement, nodes: rest }; set.satelliteId = pickActive(rest, isNodeOnline); }
      else { unset.placement = ''; unset.placementState = ''; set.satelliteId = rest[0] ?? null; }
      const ran = executionNodes(inst).includes(id);
      await instances.update(inst._id, { set, unset });
      // Le satellite retiré ferme ses écouteurs avant que sa session soit coupée.
      if (ran) await hooks.moved?.(inst.moduleId, String(inst._id), { satelliteId: id });
      await hooks.changed?.(String(inst._id));
      count++;
    }
    return count;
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
    // Chaque nœud libère son état ; le nettoyage du cœur est idempotent. L'instance n'existe déjà plus : un échec ici est journalisé,
    // pas renvoyé au client, qui ne pourrait pas réessayer (404).
    for (const n of nodesOf(inst)) {
      try { await hooks.removed?.(inst.moduleId, String(inst._id), { satelliteId: n }); } catch (e) {
        log.error?.({ module: inst.moduleId, instance: String(inst._id), err: e.message }, 'Nettoyage après suppression incomplet');
      }
    }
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
    create, validateCreate, checkSatellite, detachSatellite, update, setVaultBindings, remove, getDecrypted, toPublic,
    get: async (id) => toPublic(await getRaw(id)),
    /** Les instances d'un module absent (retiré par le catalogue) restent en base mais ne sont pas listées : elles réapparaissent à sa réinstallation. */
    list: async (filter = {}) => (await instances.list(filter)).filter((i) => registry.has(i.moduleId)).map(toPublic),
  };
}
