import { publicUser } from '../auth/index.js';
import { hashPassword } from '../auth/password.js';
import { checkPassword, DEFAULT_PASSWORD_POLICY } from '../auth/policy.js';
import { isResettable, issueResetToken, resetPath } from '../auth/password-reset.js';

const ROLES = ['admin', 'operator', 'viewer'];
const MODULE_ID = /^[a-z][a-z0-9-]{1,31}$/;
const allowedModulesSchema = { anyOf: [{ const: '*' }, { type: 'array', maxItems: 100, items: { type: 'string', pattern: MODULE_ID.source } }] };
const groupIdsSchema = { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', maxLength: 64 } };
const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 40 } } };

const adminView = (u) => ({
  ...publicUser(u), username: u.username ?? null, createdAt: u.createdAt ?? null, lastLoginAt: u.lastLoginAt ?? null, passwordChangedAt: u.passwordChangedAt ?? null,
});

const createSchema = {
  type: 'object', required: ['email', 'password', 'role'], additionalProperties: false,
  properties: {
    email: { type: 'string', format: 'email', maxLength: 254 }, username: { type: 'string', pattern: '^[a-zA-Z0-9._-]{2,40}$' },
    displayName: { type: 'string', minLength: 1, maxLength: 80 }, password: { type: 'string', maxLength: 512 },
    role: { enum: ROLES }, allowedModules: allowedModulesSchema, defaultLanguage: { enum: ['fr', 'en'] }, isActive: { type: 'boolean' },
    groupIds: groupIdsSchema, serviceOnly: { type: 'boolean' },
  },
};
const patchSchema = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: {
    displayName: { type: 'string', minLength: 1, maxLength: 80 }, username: { type: 'string', pattern: '^[a-zA-Z0-9._-]{2,40}$' },
    role: { enum: ROLES }, allowedModules: allowedModulesSchema, defaultLanguage: { enum: ['fr', 'en'] }, isActive: { type: 'boolean' },
    password: { type: 'string', maxLength: 512 },
    groupIds: groupIdsSchema, serviceOnly: { type: 'boolean' },
  },
};

/**
 * Administration des comptes. TOUTES les routes exigent le rôle admin côté serveur (jamais seulement masquées dans l'UI).
 * Aucune réponse n'expose `passwordHash` ni `tokenVersion`. Anti-verrouillage : on ne supprime / désactive / rétrograde
 * ni son propre compte, ni le dernier administrateur actif.
 */
export async function usersRoutes(app, { users, refreshTokens, trustedDevices, twoFactorChallenges, passwordResets, registry, groups = null, ownership = {} }) {
  const admin = { preHandler: app.requireRole('admin') };
  const policy = () => app.systemSettings?.get().security?.passwordPolicy ?? DEFAULT_PASSWORD_POLICY;
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  const cut = (id) => app.realtime?.gateway?.disconnectUser(id);
  const revoke = async (id) => { await users.bumpTokenVersion(id); await refreshTokens.deleteAllForUser(id); cut(id); };
  const dropDevices = async (id) => { await trustedDevices?.deleteAllForUser(id); await twoFactorChallenges?.deleteAllForUser(id); await passwordResets?.deleteAllForUser(id); };
  const unknownModules = (list) => (Array.isArray(list) ? list.filter((m) => registry && !registry.has(m)) : []);
  const dup = (e) => e?.code === 11000;
  const unknownGroups = async (ids) => { if (!Array.isArray(ids) || !ids.length) return []; const found = new Set(((await groups?.findByIds?.(ids)) ?? []).map((g) => g.id)); return ids.filter((i) => !found.has(i)); };

  app.get('/api/system/users', admin, async () => (await users.list()).map(adminView));

  app.post('/api/system/users', { ...admin, schema: { body: createSchema } }, async (req, reply) => {
    const b = req.body;
    const bad = checkPassword(b.password, policy());
    if (bad.length) return reply.code(400).send({ error: 'weak_password', message: 'mot de passe non conforme à la politique', details: bad });
    const unknown = unknownModules(b.allowedModules);
    if (unknown.length) return reply.code(400).send({ error: 'bad_request', message: `modules inconnus : ${unknown.join(', ')}` });
    const badGroups = await unknownGroups(b.groupIds);
    if (badGroups.length) return reply.code(400).send({ error: 'bad_request', message: 'groupes inconnus' });
    if (b.serviceOnly && b.role !== undefined && b.role !== 'viewer') return reply.code(400).send({ error: 'service_only_role', message: 'un compte de service est en lecture seule' });
    if (await users.findByEmail(b.email)) return reply.code(409).send({ error: 'email_taken' });
    try {
      const u = await users.create({
        email: b.email, username: b.username, displayName: b.displayName, passwordHash: await hashPassword(b.password), role: b.serviceOnly ? 'viewer' : b.role,
        allowedModules: b.serviceOnly ? [] : b.role === 'admin' ? '*' : (b.allowedModules ?? '*'), locale: b.defaultLanguage ?? 'fr', isActive: b.isActive ?? true,
        groupIds: b.groupIds ?? [], serviceOnly: b.serviceOnly === true,
      });
      audit(req, 'users.create', { target: { type: 'user', id: u._id }, meta: { email: u.email, role: u.role, serviceOnly: u.serviceOnly === true } });
      return reply.code(201).send(adminView(u));
    } catch (e) {
      if (dup(e)) return reply.code(409).send({ error: 'email_taken' });
      throw e;
    }
  });

  app.patch('/api/system/users/:id', { ...admin, schema: { params: idParams, body: patchSchema } }, async (req, reply) => {
    const target = await users.findById(req.params.id);
    if (!target) return reply.code(404).send({ error: 'not_found' });
    const { password, defaultLanguage, ...rest } = req.body;
    const self = String(target._id) === String(req.currentUser._id);
    const nextService = rest.serviceOnly ?? (target.serviceOnly === true);
    if (nextService) {
      if (self) return reply.code(409).send({ error: 'cannot_demote_self' });
      if (rest.role !== undefined && rest.role !== 'viewer') return reply.code(400).send({ error: 'service_only_role', message: 'un compte de service est en lecture seule' });
      if (rest.serviceOnly === true) { rest.role = 'viewer'; rest.allowedModules = []; }
    }
    const nextRole = rest.role ?? target.role;
    const nextActive = rest.isActive ?? (target.isActive !== false);

    const losesAdmin = target.role === 'admin' && target.isActive !== false && (nextRole !== 'admin' || !nextActive);
    if (losesAdmin) {
      if (self) return reply.code(409).send({ error: 'cannot_demote_self' });
      if ((await users.countActiveAdmins()) <= 1) return reply.code(409).send({ error: 'last_admin' });
    }
    if (self && rest.isActive === false) return reply.code(409).send({ error: 'cannot_demote_self' });
    const unknown = unknownModules(rest.allowedModules);
    if (unknown.length) return reply.code(400).send({ error: 'bad_request', message: `modules inconnus : ${unknown.join(', ')}` });
    const badGroups = await unknownGroups(rest.groupIds);
    if (badGroups.length) return reply.code(400).send({ error: 'bad_request', message: 'groupes inconnus' });

    const set = { ...rest };
    if (defaultLanguage) set.locale = defaultLanguage;
    if (nextRole === 'admin') set.allowedModules = '*';
    if (password !== undefined && target.authSource && target.authSource !== 'local') return reply.code(409).send({ error: 'external_account' });
    if (password !== undefined) {
      const bad = checkPassword(password, policy());
      if (bad.length) return reply.code(400).send({ error: 'weak_password', message: 'mot de passe non conforme à la politique', details: bad });
      set.passwordHash = await hashPassword(password);
      set.passwordChangedAt = new Date();
    }
    let updated;
    try { updated = await users.update(target._id, set); } catch (e) { if (dup(e)) return reply.code(409).send({ error: 'username_taken' }); throw e; }
    // Droits, état ou mot de passe modifiés : les sessions existantes de la cible sont révoquées immédiatement.
    if (password !== undefined || rest.role !== undefined || rest.isActive !== undefined || rest.allowedModules !== undefined || rest.groupIds !== undefined || rest.serviceOnly !== undefined) { await revoke(target._id); if (password !== undefined || rest.isActive === false) await dropDevices(target._id); }
    // Réinitialisation par un administrateur : les mots de passe d'application tombent aussi (comptes de service exceptés), une fois le
    // nouveau mot de passe enregistré.
    if (password !== undefined && !nextService) { await users.unset(target._id, ['appPasswords']); }
    app.groupResolver?.invalidate();
    audit(req, password !== undefined ? 'users.password_reset' : 'users.update', {
      target: { type: 'user', id: target._id },
      meta: { fields: Object.keys({ ...rest, ...(defaultLanguage ? { defaultLanguage } : {}), ...(password !== undefined ? { password: 1 } : {}) }), email: target.email, role: nextRole },
    });
    return adminView(updated);
  });

  // Réinitialisation d'urgence du 2FA d'un compte verrouillé : désactive le facteur, révoque postes de confiance et sessions.
  app.post('/api/system/users/:id/reset-2fa', { ...admin, schema: { params: idParams } }, async (req, reply) => {
    const target = await users.findById(req.params.id);
    if (!target) return reply.code(404).send({ error: 'not_found' });
    // Sessions d'abord : un échec en cours de route ne laisse jamais le 2FA désactivé avec des sessions encore valides.
    await revoke(target._id);
    await dropDevices(target._id);
    await users.update(target._id, { twoFactor: { enabled: false, secretEncrypted: null, enabledAt: null, backupCodes: [], lastStep: -1 } });
    audit(req, 'users.2fa_reset', { target: { type: 'user', id: target._id }, meta: { email: target.email, hadTwoFactor: target.twoFactor?.enabled === true } });
    return { ok: true };
  });

  // Lien à transmettre à l'utilisateur, qui choisit lui-même son mot de passe (24 h, usage unique). Aucun courriel requis.
  app.post('/api/system/users/:id/password-reset-link', { ...admin, config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { params: idParams } }, async (req, reply) => {
    const target = await users.findById(req.params.id);
    if (!target) return reply.code(404).send({ error: 'not_found' });
    if (!passwordResets) return reply.code(503).send({ error: 'unavailable' });
    if (!isResettable(target)) return reply.code(409).send({ error: target.authSource && target.authSource !== 'local' ? 'external_account' : 'account_not_resettable' });
    const { token, expiresAt } = await issueResetToken(passwordResets, target, 'admin');
    audit(req, 'users.password_reset_link', { target: { type: 'user', id: target._id }, meta: { email: target.email } });
    return { path: resetPath(token), expiresAt };
  });

  const linkedCredentials = async () => (await ownership.instances?.list() ?? []).flatMap((i) => Object.values(i.vaultBindings ?? {}));

  // Ce que la suppression effacera : un nombre, jamais de libellé.
  app.get('/api/system/users/:id/deletion-summary', { ...admin, schema: { params: idParams } }, async (req, reply) => {
    const target = await users.findById(req.params.id);
    if (!target) return reply.code(404).send({ error: 'not_found' });
    const linked = new Set(await linkedCredentials());
    const entries = (await ownership.vault?.list()) ?? [];
    return { privateCredentials: entries.filter((e) => e.ownerId === String(target._id) && e.visibility === 'private' && !e.managedBy && !linked.has(e.id)).length };
  });

  app.delete('/api/system/users/:id', { ...admin, schema: { params: idParams } }, async (req, reply) => {
    const target = await users.findById(req.params.id);
    if (!target) return reply.code(404).send({ error: 'not_found' });
    if (String(target._id) === String(req.currentUser._id)) return reply.code(409).send({ error: 'cannot_delete_self' });
    if (target.role === 'admin' && target.isActive !== false && (await users.countActiveAdmins()) <= 1) return reply.code(409).send({ error: 'last_admin' });
    // Ressources du compte : instances et entrées partagées passent à l'admin qui supprime (rien ne s'interrompt) ;
    // les bureaux, personnels, sont supprimés.
    // Ses entrées privées ne passent à personne : effacées, sauf celles dont une instance a besoin (transférées).
    const heir = req.currentUser._id;
    const linked = await linkedCredentials();
    const instancesMoved = (await ownership.instances?.reassignOwner(target._id, heir)) ?? 0;
    const purged = (await ownership.vault?.deletePrivateOf(target._id, linked)) ?? [];
    for (const entry of purged) await ownership.vaultRemoved?.(entry);
    const moved = {
      instances: instancesMoved,
      credentialsDeleted: purged.length,
      credentials: (await ownership.vault?.reassignOwner(target._id, heir)) ?? 0,
      desktops: (await ownership.desktops?.removeAllForUser(target._id)) ?? 0,
    };
    // Le compte disparaît en dernier : si une réaffectation échoue, la suppression peut être relancée.
    await users.remove(target._id);
    await refreshTokens.deleteAllForUser(target._id);
    cut(target._id);
    await dropDevices(target._id);
    audit(req, 'users.delete', { target: { type: 'user', id: target._id }, meta: { email: target.email, role: target.role, ...moved } });
    return { ok: true };
  });
}
