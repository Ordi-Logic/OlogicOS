// Coffre-fort d'identifiants : droits, chiffrement enveloppe, liaisons aux instances, rotation en cascade.
import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { canAccessModule } from '../auth/access.js';
import { open, seal } from './envelope.js';
import { vaultError } from './errors.js';
import { applySlot, slotFor } from './slots.js';
import { hostsOf, isTargetRule, targetsAllowed } from './targets.js';
import { isVisibility, visibilityOf } from '../auth/ownership.js';
import { CREDENTIAL_TYPES, PAYLOAD_SCHEMAS, usernamePreviewOf } from './types.js';

const ROLES = ['admin', 'operator'];
const TOUCH_EVERY_MS = 10 * 60_000;

const META_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    label: { type: 'string', minLength: 1, maxLength: 120, pattern: '\\S' },
    folder: { type: 'string', maxLength: 80 },
    description: { type: 'string', maxLength: 1000 },
    tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 40 } },
    expiresAt: { type: ['string', 'null'], maxLength: 40 },
    rotationReminderDays: { type: ['integer', 'null'], minimum: 1, maximum: 365 },
    visibility: { enum: ['private', 'shared'] },
  },
};
const ACCESS_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    allowedRoles: { type: 'array', uniqueItems: true, items: { enum: ROLES } },
    allowBlindUseForOperators: { type: 'boolean' },
    allowedTargets: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 253 } },
  },
};

const ajv = new Ajv({ allErrors: false, strict: false });
const validMeta = ajv.compile(META_SCHEMA);
const validAccess = ajv.compile(ACCESS_SCHEMA);
const validPayload = Object.fromEntries(CREDENTIAL_TYPES.map((t) => [t, ajv.compile(PAYLOAD_SCHEMAS[t])]));
/** Chemin fautif uniquement : jamais la valeur reçue. */
const where = (validate) => (validate.errors ?? []).map((e) => e.params?.missingProperty ?? e.params?.additionalProperty ?? (e.instancePath.replace(/^\//, '') || '(racine)'));

const userId = (u) => String(u._id);
/** Partager une entrée la rend utilisable (Blind-Use) par les opérateurs, sauf si l'accès est déjà ouvert à ce rôle. */
const opensToOperators = (access) => access.allowedRoles.includes('operator') || access.allowBlindUseForOperators === true;
const shareDefaults = (access) => {
  if (!access.allowedRoles.includes('operator') && access.allowBlindUseForOperators !== true) access.allowBlindUseForOperators = true;
};

/** Droits d'un utilisateur sur une entrée. `user` null = appel système (démarrage, MCP déjà autorisé). */
export function accessOf(user, entry) {
  if (user?.role === 'admin') return { visible: true, canReveal: true, canUse: true, canEdit: true, canManageAccess: true, canShare: true, owner: entry.ownerId === userId(user) };
  if (user?.role !== 'operator') return { visible: false, canReveal: false, canUse: false, canEdit: false, canManageAccess: false, canShare: false, owner: false };
  const owner = entry.ownerId !== null && entry.ownerId === userId(user);
  // Entrée privée : propriétaire (et admin) uniquement. Les instances qui l'utilisent restent servies par le système (`user` null).
  if (!owner && visibilityOf(entry) === 'private') return { visible: false, canReveal: false, canUse: false, canEdit: false, canManageAccess: false, canShare: false, owner: false };
  const inRoles = entry.accessControl.allowedRoles.includes('operator');
  const visible = owner || inRoles || entry.accessControl.allowBlindUseForOperators === true;
  return { visible, canReveal: owner || inRoles, canUse: visible, canEdit: owner, canManageAccess: false, canShare: owner, owner };
}

function parseMeta(input, { partial }) {
  if (!validMeta(input) || (!partial && !input.label)) throw vaultError(400, 'VAULT_INVALID', { fields: input.label ? where(validMeta) : ['label'] });
  const out = { ...input };
  if (out.label !== undefined) out.label = out.label.trim();
  if (out.folder !== undefined) out.folder = out.folder.trim();
  if (out.expiresAt !== undefined && out.expiresAt !== null) {
    const d = new Date(out.expiresAt);
    if (Number.isNaN(d.getTime())) throw vaultError(400, 'VAULT_INVALID', { fields: ['expiresAt'] });
    out.expiresAt = d;
  }
  return out;
}
function parseAccess(input, base) {
  if (!validAccess(input)) throw vaultError(400, 'VAULT_INVALID', { fields: where(validAccess) });
  const out = { ...base, ...input };
  if (out.allowedTargets.some((r) => !isTargetRule(r))) throw vaultError(400, 'VAULT_INVALID', { fields: ['allowedTargets'] });
  return out;
}
function parsePayload(type, payload) {
  const v = validPayload[type];
  if (!v(payload)) throw vaultError(400, 'VAULT_INVALID', { fields: where(v) });
  return payload;
}

/**
 * @param {object} deps
 * @param {object} deps.repo       dépôt `system_vault_credentials`
 * @param {object} deps.crypto     service AES-256-GCM (clé maître)
 * @param {object} deps.instances  dépôt `module_instances`
 * @param {Map}    deps.registry   registre des modules (manifestes)
 * @param {object} [deps.hooks]    { rotated(instances), changed(before, after), removed(entry) }
 */
export function createVaultService({ repo, crypto, instances, registry, hooks = {}, log = console }) {
  // Sérialise « vérifier l'usage + supprimer » avec « vérifier l'existence + lier » (processus unique).
  let chain = Promise.resolve();
  const withLock = (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };
  const touched = new Map();

  const manifestOf = (moduleId) => registry.get(moduleId)?.manifest ?? null;

  function openEntry(entry) {
    try { return open(crypto, entry.id, entry.type, entry.encryptedPayload); } catch {
      throw vaultError(503, 'VAULT_UNAVAILABLE');
    }
  }

  /** Projection publique par liste blanche : `encryptedPayload` ne peut pas en sortir. */
  function view(entry, user, usageCount) {
    const a = accessOf(user, entry);
    return {
      id: entry.id, label: entry.label, folder: entry.folder, type: entry.type, usernamePreview: entry.usernamePreview,
      description: entry.description, tags: entry.tags, expiresAt: entry.expiresAt, rotationReminderDays: entry.rotationReminderDays,
      accessControl: entry.accessControl, visibility: visibilityOf(entry), isOwner: a.owner, canShare: a.canShare,
      createdBy: entry.createdBy, createdAt: entry.createdAt, updatedAt: entry.updatedAt, lastUsedAt: entry.lastUsedAt,
      canReveal: a.canReveal, canUse: a.canUse, canEdit: a.canEdit, canManageAccess: a.canManageAccess,
      usageCount,
    };
  }

  async function load(id, user) {
    const entry = await repo.findById(id);
    // Une entrée invisible est indiscernable d'une entrée inexistante.
    if (!entry || (user !== null && !accessOf(user, entry).visible)) throw vaultError(404, 'CREDENTIAL_NOT_FOUND');
    return entry;
  }

  const usersOf = (all, id) => all.filter((i) => Object.values(i.vaultBindings ?? {}).includes(id));

  /** Instances (activées ou non) qui référencent l'entrée. */
  async function getCredentialUsage(credentialId) {
    return usersOf(await instances.list(), String(credentialId))
      .map((i) => ({ instanceId: String(i._id), moduleId: i.moduleId, name: i.name, enabled: i.enabled !== false }));
  }

  async function list(user) {
    const [entries, all] = await Promise.all([repo.list(), instances.list()]);
    return entries.filter((e) => accessOf(user, e).visible).map((e) => view(e, user, usersOf(all, e.id).length));
  }

  async function create(user, body = {}) {
    const { type, secretPayload, accessControl, ...meta } = body;
    if (!CREDENTIAL_TYPES.includes(type)) throw vaultError(400, 'VAULT_INVALID', { fields: ['type'] });
    if (accessControl !== undefined && user.role !== 'admin') throw vaultError(403, 'VAULT_FORBIDDEN');
    const m = parseMeta(meta, { partial: false });
    const payload = parsePayload(type, secretPayload);
    const access = parseAccess(accessControl ?? {}, { allowedRoles: ['admin'], allowBlindUseForOperators: false, allowedTargets: [] });
    // Un accès explicitement ouvert aux opérateurs (accessControl) vaut partage ; sinon privé par défaut.
    const visibility = isVisibility(m.visibility) ? m.visibility : (opensToOperators(access) ? 'shared' : 'private');
    if (visibility === 'shared') shareDefaults(access);
    const id = randomUUID();
    const now = new Date();
    const entry = {
      id, type, visibility, label: m.label, folder: m.folder ?? '', description: m.description ?? '', tags: m.tags ?? [],
      expiresAt: m.expiresAt ?? null, rotationReminderDays: m.rotationReminderDays ?? null,
      usernamePreview: usernamePreviewOf(type, payload), accessControl: access,
      encryptedPayload: seal(crypto, id, type, payload),
      // `ownerId` = dernier utilisateur à avoir fixé le secret (il le connaît) ; `createdBy` = auteur d'origine, affiché.
      ownerId: userId(user), createdBy: user.email ?? userId(user), createdAt: now, updatedAt: now, lastUsedAt: null, notified: null,
    };
    await repo.insert(entry);
    await hooks.changed?.(null, entry);
    return view(entry, user, 0);
  }

  async function update(user, id, body = {}) {
    const { type, secretPayload, accessControl, ...meta } = body;
    const { result, rotatedFor, before } = await withLock(async () => {
      const entry = await load(id, user);
      const a = accessOf(user, entry);
      if (!a.canEdit || (accessControl !== undefined && !a.canManageAccess)) throw vaultError(403, 'VAULT_FORBIDDEN');
      if (type !== undefined && type !== entry.type) throw vaultError(400, 'VAULT_INVALID', { fields: ['type'] });
      const set = { ...parseMeta(meta, { partial: true }), updatedAt: new Date() };
      if (accessControl !== undefined) set.accessControl = parseAccess(accessControl, entry.accessControl);
      if (set.visibility === undefined && set.accessControl && visibilityOf(entry) === 'private' && opensToOperators(set.accessControl)) set.visibility = 'shared';
      if (set.visibility !== undefined && !a.canShare) throw vaultError(403, 'VAULT_FORBIDDEN');
      if (set.visibility === 'shared' && visibilityOf(entry) !== 'shared') { set.accessControl = set.accessControl ?? structuredClone(entry.accessControl); shareDefaults(set.accessControl); }
      const linked = usersOf(await instances.list(), entry.id);
      let rotated = [];
      if (secretPayload !== undefined) {
        const payload = parsePayload(entry.type, secretPayload);
        // Le nouveau secret doit rester utilisable par toutes les instances liées : vérifié AVANT d'écrire.
        const plans = linked.map((inst) => ({ inst, config: publicFieldsFor(inst, entry, payload) }));
        set.encryptedPayload = seal(crypto, entry.id, entry.type, payload);
        set.usernamePreview = usernamePreviewOf(entry.type, payload);
        set.ownerId = userId(user);
        const saved = await repo.update(entry.id, set);
        for (const p of plans) {
          const patch = { updatedAt: set.updatedAt };
          for (const [k, v] of Object.entries(p.config)) patch[`config.${k}`] = v;
          await instances.update(p.inst._id, { set: patch, unset: {} });
        }
        rotated = linked;
        return { result: view(saved, user, linked.length), rotatedFor: rotated, before: entry };
      }
      return { result: view(await repo.update(entry.id, set), user, linked.length), rotatedFor: [], before: entry };
    });
    await hooks.changed?.(before, await repo.findById(id));
    if (rotatedFor.length) {
      // Hors verrou et sans bloquer la réponse : la collecte d'une instance peut durer.
      Promise.resolve(hooks.rotated?.(rotatedFor)).catch((e) => log.warn?.({ err: e.message }, 'Coffre : propagation de la rotation en erreur'));
    }
    return result;
  }

  async function remove(user, id) {
    const entry = await withLock(async () => {
      const e = await load(id, user);
      if (!accessOf(user, e).canEdit) throw vaultError(403, 'VAULT_FORBIDDEN');
      const usage = await getCredentialUsage(e.id);
      if (usage.length) {
        const visible = usage.filter((u) => canAccessModule(user, u.moduleId));
        throw vaultError(409, 'CREDENTIAL_IN_USE', { usageCount: usage.length, instances: visible });
      }
      await repo.delete(e.id);
      return e;
    });
    await hooks.removed?.(entry);
    return { ok: true };
  }

  /** Déchiffre pour révélation. L'appelant (route) applique 2FA et audit. */
  async function reveal(user, id) {
    const entry = await load(id, user);
    if (!accessOf(user, entry).canReveal) throw vaultError(403, 'VAULT_FORBIDDEN');
    return { type: entry.type, secretPayload: openEntry(entry) };
  }

  // ── Liaisons ──────────────────────────────────────────────────────────────────────────────────────────

  /** Valeurs NON secrètes à recopier dans `config` pour les slots d'une instance liés à `credentialId`. */
  function publicFieldsFor(inst, entry, payload) {
    const manifest = manifestOf(inst.moduleId);
    const out = {};
    for (const [slotId, id] of Object.entries(inst.vaultBindings ?? {})) {
      if (id !== entry.id) continue;
      const slot = manifest && slotFor(manifest, slotId);
      if (!slot) continue;
      Object.assign(out, publicPart(manifest, applySlot(manifest, slot, entry.type, payload).values));
    }
    return out;
  }

  const publicPart = (manifest, values) => Object.fromEntries(Object.entries(values)
    .filter(([k]) => { const f = manifest.instanceConfig.schema.find((x) => x.key === k); return f && f.type !== 'secret' && f.encrypted !== true; }));

  /**
   * Prépare la résolution d'un jeu de liaisons { slotId: credentialId } pour un module.
   * `user` non null : vérifie en plus que cet utilisateur peut utiliser chaque entrée.
   * @returns {{ values, clear, publicValues, entries }} — `values` contient des secrets : mémoire uniquement.
   */
  async function resolveBindings(manifest, bindings, { user = null } = {}) {
    const values = {}; const clear = []; const entries = [];
    for (const [slotId, credentialId] of Object.entries(bindings)) {
      const slot = slotFor(manifest, slotId);
      if (!slot || typeof credentialId !== 'string') throw vaultError(400, 'VAULT_INCOMPATIBLE', { slot: String(slotId).slice(0, 40), reason: 'slot' });
      const entry = await load(credentialId, user);
      if (user !== null && !accessOf(user, entry).canUse) throw vaultError(403, 'VAULT_FORBIDDEN');
      const applied = applySlot(manifest, slot, entry.type, openEntry(entry));
      Object.assign(values, applied.values); clear.push(...applied.clear); entries.push(entry);
    }
    return { values, clear, publicValues: publicPart(manifest, values), entries };
  }

  /** Lève 403 `VAULT_TARGET_NOT_ALLOWED` si un utilisateur non admin attache une entrée qui n'est pas la sienne hors de ses cibles autorisées. */
  function assertTargets(user, manifest, resolvedConfig, entries) {
    if (user?.role === 'admin') return;
    const hosts = hostsOf(manifest, resolvedConfig);
    for (const e of entries) {
      if (accessOf(user, e).owner) continue;
      if (!targetsAllowed(hosts, e.accessControl.allowedTargets)) throw vaultError(403, 'VAULT_TARGET_NOT_ALLOWED');
    }
  }

  /** Configuration d'exécution d'une instance liée : superpose les champs du coffre, en mémoire uniquement. */
  async function resolveInstanceConfig(manifest, inst, config) {
    let resolved;
    try { resolved = await resolveBindings(manifest, inst.vaultBindings); } catch {
      // Entrée absente, illisible ou devenue incompatible : jamais de repli sur une autre valeur.
      throw vaultError(503, 'VAULT_UNAVAILABLE');
    }
    const out = { ...config };
    for (const k of resolved.clear) delete out[k];
    Object.assign(out, resolved.values);
    const now = Date.now();
    for (const e of resolved.entries) {
      if (now - (touched.get(e.id) ?? 0) < TOUCH_EVERY_MS) continue;
      touched.set(e.id, now);
      Promise.resolve(repo.update(e.id, { lastUsedAt: new Date(now) })).catch(() => touched.delete(e.id));
    }
    return out;
  }

  return { withLock, list, create, update, remove, reveal, getCredentialUsage, resolveBindings, resolveInstanceConfig, assertTargets, view, load };
}
