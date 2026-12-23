import { ExternalAuthError } from './errors.js';

const OIDC_COOKIE = 'ologicos_oidc';
const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };
const NAME = { type: 'string', minLength: 1, maxLength: 60 };
const providerBody = (create) => ({
  type: 'object', additionalProperties: false, ...(create ? { required: ['type', 'name', 'config'] } : { minProperties: 1 }),
  properties: {
    type: { enum: ['ldap', 'oidc'] }, name: NAME, enabled: { type: 'boolean' }, autoCreate: { type: 'boolean' }, allowAdminMapping: { type: 'boolean' },
    defaultRole: { enum: ['viewer', 'operator'] }, defaultGroupIds: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 64 } },
    groupMappings: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['match'], properties: { match: { type: 'string', maxLength: 512 }, role: { enum: ['viewer', 'operator', 'admin'] }, groupId: { type: 'string', maxLength: 64 } } } },
    config: { type: 'object', maxProperties: 30 },
    secret: { type: 'string', maxLength: 4096 },
  },
});

/** Statut HTTP + code public d'une erreur d'authentification externe (les échecs d'identifiants restent génériques). */
export function errorResponse(e) {
  if (!(e instanceof ExternalAuthError)) return null;
  switch (e.code) {
    case 'INVALID_CREDENTIALS': return { status: 401, body: { error: 'invalid_credentials' } };
    case 'NOT_PROVISIONED': return { status: 403, body: { error: 'not_provisioned' } };
    case 'ACCOUNT_CONFLICT': return { status: 409, body: { error: 'account_conflict' } };
    case 'LICENSE_FEATURE_REQUIRED': return { status: 402, body: { error: 'LICENSE_FEATURE_REQUIRED', feature: 'external-auth' } };
    case 'MISCONFIGURED': return { status: 502, body: { error: 'provider_misconfigured' } };
    default: return { status: 502, body: { error: 'provider_unavailable' } };
  }
}

/** Routes OIDC publiques (démarrage/retour), liste publique des fournisseurs et administration (admin). */
export function registerExternalRoutes(app, { identity, users, config, issueRefresh, audit, hasLockedSession }) {
  const admin = { preHandler: app.requireRole('admin') };
  const redirectUriOf = (req, idp) => `${(idp.config.redirectBase || `${req.protocol}://${req.host}`).replace(/\/+$/, '')}/api/auth/oidc/${idp.id}/callback`;
  const fail = (reply, code) => reply.redirect(`/?auth_error=${encodeURIComponent(code)}`);

  app.get('/api/auth/providers', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async () => identity.listPublic());

  app.get('/api/auth/oidc/:id/start', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { params: idParams } }, async (req, reply) => {
    try {
      const idp = await identity.repo.findById(req.params.id);
      if (!idp) return fail(reply, 'invalid_credentials');
      const s = await identity.oidcStart(req.params.id, { redirectUri: redirectUriOf(req, idp), forceLogin: !!(await hasLockedSession?.(req)) });
      const token = app.jwt.sign({ scope: 'oidc_state', idp: idp.id, state: s.state, nonce: s.nonce, verifier: s.verifier }, { expiresIn: 600 });
      reply.setCookie(OIDC_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/api/auth/oidc', maxAge: 600 });
      return reply.redirect(s.url);
    } catch (e) {
      const r = errorResponse(e); if (!r) throw e;
      return fail(reply, r.body.error);
    }
  });

  app.get('/api/auth/oidc/:id/callback', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { params: idParams, querystring: { type: 'object', properties: { code: { type: 'string', maxLength: 4096 }, state: { type: 'string', maxLength: 256 }, error: { type: 'string', maxLength: 128 } } } } }, async (req, reply) => {
    const cookie = req.cookies?.[OIDC_COOKIE];
    reply.clearCookie(OIDC_COOKIE, { path: '/api/auth/oidc' });
    let st;
    try { st = app.jwt.verify(cookie ?? ''); } catch { return fail(reply, 'invalid_credentials'); }
    const { code, state, error } = req.query;
    if (st.scope !== 'oidc_state' || st.idp !== req.params.id || !state || state !== st.state) return fail(reply, 'invalid_credentials');
    if (error || !code) { audit(req, 'auth.login.failure', { outcome: 'failure', meta: { reason: 'idp_error', provider: req.params.id } }); return fail(reply, 'invalid_credentials'); }
    try {
      const idp = await identity.repo.findById(req.params.id);
      const { user } = await identity.oidcFinish(req.params.id, { code, redirectUri: redirectUriOf(req, idp), verifier: st.verifier, nonce: st.nonce });
      await users.touchLogin(user._id);
      await issueRefresh(reply, user._id);
      audit(req, 'auth.login.success', { actor: user, meta: { provider: idp.name } });
      return reply.redirect('/');
    } catch (e) {
      const r = errorResponse(e); if (!r) throw e;
      audit(req, 'auth.login.failure', { outcome: 'failure', meta: { reason: e.code, provider: req.params.id } });
      return fail(reply, r.body.error);
    }
  });

  // ───── Administration ─────
  const guardLicense = async (req, reply) => (identity.licensed() ? undefined : reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', feature: 'external-auth' }));
  const dup = (e) => e?.code === 11000;
  const bad = (reply, e) => (e instanceof ExternalAuthError && e.status === 400 ? reply.code(400).send({ error: 'bad_request', message: e.code }) : null);

  app.get('/api/system/identity-providers', admin, async () => identity.list());

  app.post('/api/system/identity-providers', { ...admin, preHandler: [app.requireRole('admin'), guardLicense], schema: { body: providerBody(true) } }, async (req, reply) => {
    try {
      const created = await identity.create(req.body);
      audit(req, 'identity_provider.create', { target: { type: 'identity_provider', id: created.id }, meta: { type: created.type, name: created.name } });
      return reply.code(201).send(created);
    } catch (e) {
      if (dup(e)) return reply.code(409).send({ error: 'name_taken' });
      const r = bad(reply, e); if (r) return r;
      throw e;
    }
  });

  app.patch('/api/system/identity-providers/:id', { preHandler: [app.requireRole('admin'), guardLicense], schema: { params: idParams, body: providerBody(false) } }, async (req, reply) => {
    if (req.body.type !== undefined) return reply.code(400).send({ error: 'bad_request', message: 'type_immutable' });
    try {
      const updated = await identity.update(req.params.id, req.body);
      if (!updated) return reply.code(404).send({ error: 'not_found' });
      audit(req, 'identity_provider.update', { target: { type: 'identity_provider', id: updated.id }, meta: { fields: Object.keys(req.body).map((f) => (f === 'secret' ? 'secret' : f)) } });
      return updated;
    } catch (e) {
      if (dup(e)) return reply.code(409).send({ error: 'name_taken' });
      const r = bad(reply, e); if (r) return r;
      throw e;
    }
  });

  app.delete('/api/system/identity-providers/:id', { ...admin, schema: { params: idParams } }, async (req, reply) => {
    if (!(await identity.remove(req.params.id))) return reply.code(404).send({ error: 'not_found' });
    audit(req, 'identity_provider.delete', { target: { type: 'identity_provider', id: req.params.id } });
    return { ok: true };
  });

  // Test de connexion : brouillon (corps complet) ou fournisseur enregistré (`:id`). Retourne uniquement { ok, code?, userFound? }.
  const testBody = { ...providerBody(false), minProperties: 0, properties: { ...providerBody(false).properties, testUsername: { type: 'string', maxLength: 256 } } };
  app.post('/api/system/identity-providers/test', { preHandler: [app.requireRole('admin'), guardLicense], config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { body: testBody } }, async (req) => identity.test(null, req.body));
  app.post('/api/system/identity-providers/:id/test', { preHandler: [app.requireRole('admin'), guardLicense], config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { params: idParams, body: testBody } }, async (req, reply) => {
    const r = await identity.test(req.params.id, req.body ?? {});
    return r ?? reply.code(404).send({ error: 'not_found' });
  });
}
