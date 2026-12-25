import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { verifyPassword } from './password.js';

/**
 * Mots de passe d'application : secrets générés par le serveur pour les protocoles qui ne portent pas de second facteur (LDAP).
 * Aléatoire fort (125 bits) : une empreinte SHA-256 suffit, sans coût argon2 à chaque connexion. Affichés une seule fois.
 */
export const APP_PASSWORD_SCOPES = Object.freeze(['ldap']);
export const MAX_APP_PASSWORDS = 10;
const FEATURE = { ldap: 'ldap-server' };
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32 signes, sans caractères ambigus

const digest = (s) => createHash('sha256').update(String(s)).digest();

export function generateAppPassword() {
  const chars = [...randomBytes(25)].map((b) => ALPHABET[b & 31]).join('');
  return chars.match(/.{5}/g).join('-');
}

/** Entrée de la fiche correspondant au secret, ou null. Toutes les entrées sont comparées (temps constant). */
export function matchAppPassword(user, password, scope) {
  const got = digest(password);
  let found = null;
  for (const e of user?.appPasswords ?? []) {
    const same = timingSafeEqual(got, Buffer.from(String(e.hash).padEnd(64, '0').slice(0, 64), 'hex'));
    if (same && e.scope === scope) found = e;
  }
  return found;
}

const view = (e) => ({ id: e.id, scope: e.scope, label: e.label, createdAt: e.createdAt ?? null, lastUsedAt: e.lastUsedAt ?? null });
const bodySchema = (extra = {}) => ({
  type: 'object', required: ['label'], additionalProperties: false,
  properties: { label: { type: 'string', minLength: 1, maxLength: 60 }, scope: { enum: APP_PASSWORD_SCOPES }, ...extra },
});
const external = (u) => !!u.authSource && u.authSource !== 'local';

export function registerAppPasswordRoutes(app, { users, audit }) {
  const licensed = (scope) => (app.license ? app.license.hasFeature(FEATURE[scope]) === true : true);
  const strict = { rateLimit: { max: 10, timeWindow: '1 minute' } };
  const list = (u) => (u.appPasswords ?? []).map(view);
  const admin = app.requireRole('admin');

  async function create(req, reply, target) {
    const scope = req.body.scope ?? 'ldap';
    if (!licensed(scope)) return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', feature: FEATURE[scope] });
    const password = generateAppPassword();
    const entry = { id: randomUUID(), scope, label: req.body.label.trim() || scope, hash: digest(password).toString('hex'), createdAt: new Date(), lastUsedAt: null };
    if (!(await users.addAppPassword(target._id, entry, MAX_APP_PASSWORDS))) return reply.code(409).send({ error: 'too_many_app_passwords' });
    audit(req, 'auth.app_password.create', { target: { type: 'user', id: target._id }, meta: { scope, label: entry.label } });
    return reply.code(201).send({ ...view(entry), password });
  }

  async function remove(req, reply, target, id) {
    if (!(await users.removeAppPassword(target._id, id))) return reply.code(404).send({ error: 'not_found' });
    audit(req, 'auth.app_password.revoke', { target: { type: 'user', id: target._id } });
    return { ok: true };
  }

  // ───── Mes mots de passe d'application ─────
  app.get('/api/auth/app-passwords', async (req) => ({ available: licensed('ldap'), items: list(req.currentUser) }));

  app.post('/api/auth/app-passwords', { config: strict, schema: { body: bodySchema({ currentPassword: { type: 'string', maxLength: 512 } }) } }, async (req, reply) => {
    const me = req.currentUser;
    // Compte externe (LDAP/OIDC) : aucun mot de passe local à redemander, la session fait foi.
    if (!external(me) && !(await verifyPassword(me.passwordHash, req.body.currentPassword ?? ''))) {
      audit(req, 'auth.app_password.create', { outcome: 'failure', meta: { reason: 'bad_current_password' } });
      return reply.code(403).send({ error: 'invalid_current_password' });
    }
    return create(req, reply, me);
  });

  app.delete('/api/auth/app-passwords/:id', async (req, reply) => remove(req, reply, req.currentUser, req.params.id));

  // ───── Administration : consultation et révocation ; création pour les seuls comptes de service (ils n'ouvrent pas de session) ─────
  const withTarget = (handler) => async (req, reply) => {
    const target = await users.findById(req.params.id);
    return target ? handler(req, reply, target) : reply.code(404).send({ error: 'not_found' });
  };

  app.get('/api/system/users/:id/app-passwords', { preHandler: admin }, withTarget(async (req, reply, target) => ({ available: licensed('ldap'), items: list(target) })));

  app.post('/api/system/users/:id/app-passwords', { preHandler: admin, config: { rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { body: bodySchema() } }, withTarget(async (req, reply, target) => {
    if (target.serviceOnly !== true) return reply.code(409).send({ error: 'service_account_only' });
    return create(req, reply, target);
  }));

  app.delete('/api/system/users/:id/app-passwords/:pwId', { preHandler: admin }, withTarget(async (req, reply, target) => remove(req, reply, target, req.params.pwId)));
}
