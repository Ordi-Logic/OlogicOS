/**
 * `GET /api/sso/ticket?moduleId&instanceId&state` — appelée par la page `/sso` du portail une fois le visiteur connecté
 * (jeton d'accès Bearer : pas de risque CSRF). Retourne l'URL de retour du site, ticket à usage unique inclus.
 */
import { verifyPassword, dummyVerify } from '../auth/password.js';

const SSO_PARAMS = {
  moduleId: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,31}$' }, instanceId: { type: 'string', minLength: 1, maxLength: 64 }, state: { type: 'string', minLength: 16, maxLength: 1500 },
};

export async function ssoRoutes(app, { sso, registry, users = null }) {
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  app.get('/api/sso/ticket', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { querystring: { type: 'object', required: ['moduleId', 'instanceId', 'state'], additionalProperties: false, properties: {
      moduleId: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,31}$' }, instanceId: { type: 'string', minLength: 1, maxLength: 64 }, state: { type: 'string', minLength: 16, maxLength: 1500 },
    } } },
  }, async (req, reply) => {
    const { moduleId, instanceId, state } = req.query;
    if (registry?.get(moduleId)?.status !== 'loaded') return reply.code(404).send({ error: 'SSO_UNAVAILABLE' });
    try {
      const r = await sso.issue({ user: req.currentUser, moduleId, instanceId, state });
      audit(req, 'sso.ticket', { target: { type: 'module-instance', id: `${moduleId}:${instanceId}` } });
      return r;
    } catch (e) {
      if (e?.code === 'SSO_UNAVAILABLE') return reply.code(404).send({ error: 'SSO_UNAVAILABLE' });
      throw e;
    }
  });

  /**
   * Compte de service (`serviceOnly`) : il n'ouvre aucune session de console, mais doit pouvoir s'identifier auprès d'un site via le portail.
   * Cette route vérifie le mot de passe et délivre directement le ticket (aucun jeton d'accès, aucun cookie). Les comptes normaux
   * passent par la connexion habituelle (2FA incluse) : réponse générique identique à des identifiants invalides.
   */
  if (users) app.post('/api/sso/service-login', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['email', 'password', 'moduleId', 'instanceId', 'state'], additionalProperties: false, properties: {
      email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 512 }, ...SSO_PARAMS,
    } } },
  }, async (req, reply) => {
    const { email, password, moduleId, instanceId, state } = req.body;
    const invalid = () => reply.code(401).send({ error: 'invalid_credentials' });
    const user = await users.findByEmail(email);
    if (!user) { await dummyVerify(password); audit(req, 'auth.login.failure', { actorEmail: email, outcome: 'failure', meta: { reason: 'unknown_user', via: 'sso' } }); return invalid(); }
    if (!(await verifyPassword(user.passwordHash, password))) { audit(req, 'auth.login.failure', { actor: user, outcome: 'failure', meta: { reason: 'bad_password', via: 'sso' } }); return invalid(); }
    if (user.isActive === false || user.serviceOnly !== true || user.twoFactor?.enabled === true) {
      audit(req, 'auth.login.failure', { actor: user, outcome: 'failure', meta: { reason: user.isActive === false ? 'suspended' : 'not_service_only', via: 'sso' } });
      return invalid();
    }
    if (registry?.get(moduleId)?.status !== 'loaded') return reply.code(404).send({ error: 'SSO_UNAVAILABLE' });
    try {
      const r = await sso.issue({ user, moduleId, instanceId, state });
      audit(req, 'sso.ticket', { actor: user, target: { type: 'module-instance', id: `${moduleId}:${instanceId}` }, meta: { serviceOnly: true } });
      return r;
    } catch (e) {
      if (e?.code === 'SSO_UNAVAILABLE') return reply.code(404).send({ error: 'SSO_UNAVAILABLE' });
      throw e;
    }
  });
}
