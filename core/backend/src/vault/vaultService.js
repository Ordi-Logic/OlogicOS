// Coffre-fort d'identifiants : droits, chiffrement enveloppe, liaisons aux instances, rotation en cascade.
import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { canAccessModule } from '../auth/access.js';
import { open, seal } from './envelope.js';
import { vaultError } from './errors.js';
import { applySlot, slotFor } from './slots.js';
import { hostsOf, isTargetRule, targetsAllowed } from './targets.js';
import { isVisibility, visibilityOf } from '../auth/ownership.js';
import { CREDENTIAL_TYPES, PAYLOAD_SCHEMAS, TOTP_KEYS, TOTP_SCHEMA, normalizeTotp, usernamePreviewOf } from './types.js';
import { base32Decode, hotp } from '../auth/totp.js';
import { MAX_URLS, normalizeUrl, urlMatches } from './urls.js';

const ROLES = ['admin', 'operator'];
/** Types d'un coffre personnel de lecteur (viewer) : rien qui serve à administrer un équipement. */
export const PERSONAL_TYPES = ['username_password', 'totp', 'secure_note'];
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
    urls: { type: 'array', maxItems: MAX_URLS, items: { type: 'string', minLength: 1, maxLength: 2048 } },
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
const validTotp = ajv.compile(TOTP_SCHEMA);
/** Chemin fautif uniquement : jamais la valeur reçue. */
const where = (validate) => (validate.errors ?? []).map((e) => e.params?.missingProperty ?? e.params?.additionalProperty ?? (e.instancePath.replace(/^\//, '') || '(racine)'));

const userId = (u) => String(u._id);
/** Partager une entrée la rend utilisable (Blind-Use) par les opérateurs, sauf si l'accès est déjà ouvert à ce rôle. */
const opensToOperators = (access) => access.allowedRoles.includes('operator') || access.allowBlindUseForOperators === true;
const shareDefaults = (access) => {
  if (!access.allowedRoles.includes('operator') && access.allowBlindUseForOperators !== true) access.allowBlindUseForOperators = true;
};

const NO_ACCESS = Object.freeze({ visible: false, canReveal: false, canUse: false, canEdit: false, canManageAccess: false, canShare: false, owner: false });

/** Entrée privée d'un autre utilisateur : fermée à tous les autres, administrateurs compris. */
export const isPrivateToOther = (user, entry) => visibilityOf(entry) === 'private' && (entry.ownerId ?? null) !== null && entry.ownerId !== String(user?._id);

/** Droits d'un utilisateur sur une entrée. `user` null = appel système (démarrage, jobs), qui ne passe pas par ici pour déchiffrer. */
export function accessOf(user, entry) {
  if (!['admin', 'operator', 'viewer'].includes(user?.role) || isPrivateToOther(user, entry)) return { ...NO_ACCESS };
  const owner = (entry.ownerId ?? null) !== null && entry.ownerId === String(user._id);
  if (user.role === 'admin') return { visible: true, canReveal: true, canUse: true, canEdit: true, canManageAccess: true, canShare: true, owner };
  // Entrée privée sans propriétaire (certificat géré par un module) : administrateurs seulement.
  if (!owner && visibilityOf(entry) === 'private') return { ...NO_ACCESS };
  // Lecteur : ses propres entrées, sans partage. Une entrée partagée qu'il aurait gardée ne se modifie plus.
  if (user.role === 'viewer') return owner ? { visible: true, canReveal: true, canUse: true, canEdit: visibilityOf(entry) === 'private', canManageAccess: false, canShare: false, owner } : { ...NO_ACCESS };
  const inRoles = entry.accessControl.allowedRoles.includes('operator');
  const visible = owner || inRoles || entry.accessControl.allowBlindUseForOperators === true;
  return { visible, canReveal: owner || inRoles, canUse: visible, canEdit: owner, canManageAccess: false, canShare: owner, owner };
}

function parseMeta(input, { partial }) {
  if (!validMeta(input) || (!partial && !input.label)) throw vaultError(400, 'VAULT_INVALID', { fields: input.label ? where(validMeta) : ['label'] });
  const out = { ...input };
  if (out.label !== undefined) out.label = out.label.trim();
  if (out.folder !== undefined) out.folder = out.folder.trim();
  if (out.urls !== undefined) {
    const urls = out.urls.map(normalizeUrl);
    if (urls.includes(null)) throw vaultError(400, 'VAULT_INVALID', { fields: ['urls'] });
    out.urls = [...new Set(urls)];
  }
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

const withoutTotp = (p) => Object.fromEntries(Object.entries(p).filter(([k]) => !TOTP_KEYS.includes(k)));
const onlyTotp = (p) => Object.fromEntries(Object.entries(p).filter(([k]) => TOTP_KEYS.includes(k)));
const hasTotpOf = (type, payload) => type === 'username_password' && !!payload.totpSecret;

/** Champ `totp` d'une requête : `undefined` = inchangé, `null` = retiré, objet = remplacé. */
function parseTotp(type, totp) {
  if (totp === undefined || totp === null) {
    if (totp === null && type !== 'username_password') throw vaultError(400, 'VAULT_INVALID', { fields: ['totp'] });
    return totp;
  }
  const out = normalizeTotp(totp);
  if (type !== 'username_password' || !validTotp(out)) throw vaultError(400, 'VAULT_INVALID', { fields: ['totp'] });
  return out;
}

/** Nouveau contenu secret ; `previous` (ancien contenu) sert à conserver le TOTP quand la requête n'en parle pas. */
function nextPayload(type, payload, totp, previous = null) {
  const input = normalizeTotp(payload);
  if (type !== 'username_password' || !input || typeof input !== 'object') return parsePayload(type, input);
  if (totp !== undefined) return parsePayload(type, { ...withoutTotp(input), ...totp });
  const kept = previous && !input.totpSecret ? onlyTotp(previous) : {};
  return parsePayload(type, { ...input, ...kept });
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
  const watchers = new Set();
  /** Prévient les consommateurs de certificats gérés (`ctx.certificates.onChange`) : id seul, jamais de contenu. */
  const notifyManaged = (entry) => {
    if (!entry?.managedBy) return;
    for (const fn of watchers) {
      try { Promise.resolve(fn({ id: entry.id })).catch((e) => log.warn?.({ err: e.message }, 'Coffre : consommateur de certificats en erreur')); } catch (e) { log.warn?.({ err: e.message }, 'Coffre : consommateur de certificats en erreur'); }
    }
  };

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
      urls: entry.urls ?? [], accessControl: entry.accessControl, visibility: visibilityOf(entry), isOwner: a.owner, canShare: a.canShare,
      hasTotp: entry.type === 'totp' || entry.hasTotp === true,
      managedBy: entry.managedBy ?? null, createdBy: entry.createdBy, createdAt: entry.createdAt, updatedAt: entry.updatedAt, lastUsedAt: entry.lastUsedAt,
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

  /** Entrées brutes (cœur seulement) : droits à appliquer par l'appelant. */
  const entries = () => repo.list();

  async function create(user, body = {}) {
    const { type, secretPayload, accessControl, totp, ...meta } = body;
    if (!CREDENTIAL_TYPES.includes(type)) throw vaultError(400, 'VAULT_INVALID', { fields: ['type'] });
    if (accessControl !== undefined && user.role !== 'admin') throw vaultError(403, 'VAULT_FORBIDDEN');
    const viewer = user.role === 'viewer';
    if (viewer && (!PERSONAL_TYPES.includes(type) || meta.visibility === 'shared')) throw vaultError(403, 'VAULT_FORBIDDEN');
    const m = parseMeta(meta, { partial: false });
    const payload = nextPayload(type, secretPayload, parseTotp(type, totp));
    const access = parseAccess(accessControl ?? {}, { allowedRoles: ['admin'], allowBlindUseForOperators: false, allowedTargets: [] });
    // Un accès explicitement ouvert aux opérateurs (accessControl) vaut partage ; sinon privé par défaut.
    const visibility = isVisibility(m.visibility) ? m.visibility : (opensToOperators(access) ? 'shared' : 'private');
    if (visibility === 'shared') shareDefaults(access);
    const id = randomUUID();
    const now = new Date();
    const entry = {
      id, type, visibility, label: m.label, folder: m.folder ?? '', description: m.description ?? '', tags: m.tags ?? [],
      expiresAt: m.expiresAt ?? null, rotationReminderDays: m.rotationReminderDays ?? null, urls: m.urls ?? [],
      usernamePreview: usernamePreviewOf(type, payload), hasTotp: hasTotpOf(type, payload), accessControl: access,
      encryptedPayload: seal(crypto, id, type, payload),
      // `ownerId` = dernier utilisateur à avoir fixé le secret (il le connaît) ; `createdBy` = auteur d'origine, affiché.
      ownerId: userId(user), createdBy: user.email ?? userId(user), createdAt: now, updatedAt: now, lastUsedAt: null, notified: null,
    };
    await repo.insert(entry);
    await hooks.changed?.(null, entry);
    return view(entry, user, 0);
  }

  async function update(user, id, body = {}) {
    const { type, secretPayload, accessControl, totp, ...meta } = body;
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
      // Une entrée restée liée à une instance propagerait le changement : hors des droits d'un lecteur.
      if (user.role === 'viewer' && linked.length) throw vaultError(403, 'VAULT_FORBIDDEN');
      const code = parseTotp(entry.type, totp);
      if (secretPayload !== undefined) {
        const previous = code === undefined && entry.hasTotp ? openEntry(entry) : null;
        const saved = await writeSecret(entry, { ...set, ownerId: userId(user) }, nextPayload(entry.type, secretPayload, code, previous), linked);
        return { result: view(saved, user, linked.length), rotatedFor: linked, before: entry };
      }
      if (code !== undefined) {
        // TOTP seul : ni rotation (les instances liées n'en reçoivent rien) ni changement de propriétaire du mot de passe.
        const payload = nextPayload(entry.type, openEntry(entry), code);
        Object.assign(set, { encryptedPayload: seal(crypto, entry.id, entry.type, payload), hasTotp: hasTotpOf(entry.type, payload) });
      }
      return { result: view(await repo.update(entry.id, set), user, linked.length), rotatedFor: [], before: entry };
    });
    await afterWrite(before, await repo.findById(id), rotatedFor);
    return result;
  }

  /**
   * Nouveau secret : vérifié contre toutes les instances liées AVANT d'écrire, puis champs publics recopiés dans leur config.
   * Tout ou rien (MongoDB autonome : pas de transaction) : si une écriture échoue, l'entrée et les instances déjà modifiées sont restaurées.
   */
  async function writeSecret(entry, set, payload, linked) {
    // Valeurs actuelles relevées avant toute écriture.
    const plans = linked.map((inst) => {
      const config = publicFieldsFor(inst, entry, payload);
      const had = Object.keys(config).filter((k) => inst.config?.[k] !== undefined);
      return {
        inst, config,
        restore: Object.fromEntries(had.map((k) => [`config.${k}`, structuredClone(inst.config[k])])),
        drop: Object.fromEntries(Object.keys(config).filter((k) => !had.includes(k)).map((k) => [`config.${k}`, ''])),
      };
    });
    const change = { ...set, encryptedPayload: seal(crypto, entry.id, entry.type, payload), usernamePreview: usernamePreviewOf(entry.type, payload), hasTotp: hasTotpOf(entry.type, payload) };
    const previous = Object.fromEntries(Object.keys(change).map((k) => [k, structuredClone(entry[k] ?? null)]));
    const saved = await repo.update(entry.id, change);
    const touched = [];
    try {
      for (const p of plans) {
        const patch = { updatedAt: set.updatedAt };
        for (const [k, v] of Object.entries(p.config)) patch[`config.${k}`] = v;
        touched.push(p); // l'écriture en échec a pu s'appliquer en partie : elle est restaurée aussi
        await instances.update(p.inst._id, { set: patch, unset: {} });
      }
    } catch (e) {
      const undo = [() => repo.update(entry.id, previous), ...touched.map((p) => () => instances.update(p.inst._id, { set: p.restore, unset: p.drop }))];
      for (const fn of undo) {
        try { await fn(); } catch (err) { log.error?.({ credential: entry.id, err: err.message }, 'Coffre : rotation annulée incomplètement, à vérifier'); }
      }
      throw e;
    }
    return saved;
  }

  async function afterWrite(before, after, rotatedFor) {
    await hooks.changed?.(before, after);
    if (rotatedFor.length) {
      // Hors verrou et sans bloquer la réponse : la collecte d'une instance peut durer.
      Promise.resolve(hooks.rotated?.(rotatedFor)).catch((e) => log.warn?.({ err: e.message }, 'Coffre : propagation de la rotation en erreur'));
    }
    notifyManaged(after);
  }

  async function remove(user, id) {
    return removeWhere(user, id, (e) => { if (!accessOf(user, e).canEdit) throw vaultError(403, 'VAULT_FORBIDDEN'); });
  }

  async function removeWhere(user, id, check) {
    const entry = await withLock(async () => {
      const e = await load(id, user);
      check(e);
      const usage = await getCredentialUsage(e.id);
      if (usage.length) {
        const visible = user === null ? [] : usage.filter((u) => canAccessModule(user, u.moduleId));
        throw vaultError(409, 'CREDENTIAL_IN_USE', { usageCount: usage.length, instances: visible });
      }
      await repo.delete(e.id);
      return e;
    });
    await hooks.removed?.(entry);
    notifyManaged(entry);
    return { ok: true };
  }

  // ── Certificats gérés par un module (`ctx.certificates`) ──────────────────────────────────────────────

  const ownedBy = (moduleId) => (e) => { if (e.managedBy !== moduleId || e.type !== 'certificate') throw vaultError(404, 'CREDENTIAL_NOT_FOUND'); };

  /**
   * Crée (sans `id`) ou renouvelle un certificat géré par `moduleId`. `ownerId` et `visibility` ne servent qu'à la création :
   * les choix faits ensuite dans le coffre sont conservés. Le renouvellement se propage aux instances liées comme une rotation.
   */
  async function publishManaged(moduleId, { id, label, certificatePem, privateKeyPem, expiresAt = null, ownerId = null, visibility = 'shared' } = {}) {
    const payload = parsePayload('certificate', { certificatePem, privateKeyPem });
    const meta = parseMeta({ label, expiresAt }, { partial: false });
    const now = new Date();
    if (!id) {
      const access = { allowedRoles: ['admin'], allowBlindUseForOperators: visibility === 'shared', allowedTargets: [] };
      const newId = randomUUID();
      const entry = {
        id: newId, type: 'certificate', managedBy: moduleId, visibility: visibility === 'private' ? 'private' : 'shared',
        label: meta.label, folder: '', description: '', tags: [], expiresAt: meta.expiresAt ?? null, rotationReminderDays: null,
        usernamePreview: null, accessControl: access, encryptedPayload: seal(crypto, newId, 'certificate', payload),
        ownerId: ownerId === null ? null : String(ownerId), createdBy: moduleId, createdAt: now, updatedAt: now, lastUsedAt: null, notified: null,
      };
      await repo.insert(entry);
      await afterWrite(null, entry, []);
      return { id: newId };
    }
    const { before, linked } = await withLock(async () => {
      const entry = await load(id, null);
      ownedBy(moduleId)(entry);
      const users = usersOf(await instances.list(), entry.id);
      await writeSecret(entry, { label: meta.label, expiresAt: meta.expiresAt ?? null, updatedAt: now }, payload, users);
      return { before: entry, linked: users };
    });
    await afterWrite(before, await repo.findById(id), linked);
    return { id: before.id };
  }

  const removeManaged = (moduleId, id) => removeWhere(null, id, ownedBy(moduleId));

  /** Certificats gérés ET partagés (consommateurs) : métadonnées seulement. */
  async function listManaged() {
    return (await repo.list())
      .filter((e) => e.managedBy && e.type === 'certificate' && visibilityOf(e) === 'shared')
      .map((e) => ({ id: e.id, label: e.label, expiresAt: e.expiresAt, updatedAt: e.updatedAt }));
  }

  /** Contenu d'un certificat géré et partagé : usage backend seul (clé privée). */
  async function resolveManaged(id) {
    const entry = await load(id, null);
    if (!entry.managedBy || entry.type !== 'certificate' || visibilityOf(entry) !== 'shared') throw vaultError(404, 'CREDENTIAL_NOT_FOUND');
    return openEntry(entry);
  }

  /** Certificat choisi par un administrateur pour l'interface (cœur seulement) : clé privée, usage backend. */
  async function openCertificate(id) {
    const entry = await load(id, null);
    if (entry.type !== 'certificate') throw vaultError(404, 'CREDENTIAL_NOT_FOUND');
    return openEntry(entry);
  }

  const onManagedChange = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };

  /** Déchiffre pour révélation. L'appelant (route) applique 2FA et audit. */
  async function reveal(user, id) {
    const entry = await load(id, user);
    if (!accessOf(user, entry).canReveal) throw vaultError(403, 'VAULT_FORBIDDEN');
    return { type: entry.type, secretPayload: openEntry(entry) };
  }

  /** Code TOTP courant : permis dès qu'on peut utiliser l'entrée (Blind-Use compris), la clé ne sort jamais. */
  async function totpCode(user, id, now = Date.now()) {
    const entry = await load(id, user);
    if (!accessOf(user, entry).canUse) throw vaultError(403, 'VAULT_FORBIDDEN');
    const p = openEntry(entry);
    if (!p.totpSecret) throw vaultError(404, 'VAULT_NO_TOTP');
    const period = Number(p.totpPeriod ?? 30);
    const seconds = Math.floor(now / 1000);
    const code = hotp(base32Decode(p.totpSecret), Math.floor(seconds / period), { algorithm: p.totpAlgorithm, digits: Number(p.totpDigits ?? 6) });
    return { code, period, remaining: period - (seconds % period) };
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

  return { withLock, publishManaged, removeManaged, listManaged, resolveManaged, openCertificate, onManagedChange, list, entries, create, update, remove, reveal, totpCode, getCredentialUsage, resolveBindings, resolveInstanceConfig, assertTargets, view, load };
}
