import { sha256, idpError } from './service.js';

/**
 * Côté interface : validation d'une demande de connexion par l'utilisateur connecté (jeton d'accès vérifié par le
 * cœur, donc ni session verrouillée, ni compte de service, ni 2FA imposé manquant) et administration (admin).
 */
const idParams = { type: 'object', properties: { id: { type: 'string', maxLength: 64 } } };
const strings = (max) => ({ type: 'array', maxItems: max, items: { type: 'string', maxLength: 2048 } });
const clientProps = {
  name: { type: 'string', maxLength: 60 }, type: { type: 'string', maxLength: 20 },
  redirectUris: strings(20), postLogoutRedirectUris: strings(20), appUrl: { type: ['string', 'null'], maxLength: 2048 },
  allowedUserIds: strings(500), allowedGroupIds: strings(500), enabled: { type: 'boolean' }, emailVerified: { type: 'boolean' },
};
const clientBody = { type: 'object', additionalProperties: false, properties: clientProps };

export async function idpAppRoutes(app, { service, audit }) {
  const admin = app.requireRole('admin');
  const licensedOnly = async (_req, reply) => (service.licensed() ? undefined : reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', feature: 'sso-provider' }));
  const run = async (reply, fn) => {
    try { return await fn(); } catch (e) { if (!e.status) throw e; return reply.code(e.status).send({ error: e.code }); }
  };
  const target = (id) => ({ type: 'sso_client', id });

  app.post('/api/idp/authorize', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['request'], additionalProperties: false, properties: { request: { type: 'string', pattern: '^[A-Za-z0-9_-]{20,64}$' } } } },
  }, async (req, reply) => run(reply, async () => {
    const iss = service.ready();
    const claimed = await service.claim('request', req.body.request);
    if (!claimed || claimed.reused) throw idpError('request_expired', 404);
    const r = claimed.grant;
    const client = await service.activeClient(r.clientId);
    if (!client) throw idpError('request_expired', 404);
    const user = req.currentUser;
    if (!service.allows(client, user)) {
      audit(req, 'sso.login.denied', { outcome: 'failure', target: target(client.id), meta: { reason: 'not_allowed' } });
      return reply.code(403).send({ error: 'access_denied', application: client.name });
    }
    const code = await service.issue('code', {
      clientId: client.id, userId: String(user._id), tv: user.tokenVersion, sid: req.user.sid,
      scope: r.scope ?? '', nonce: r.nonce ?? null, challenge: r.challenge ?? null, redirectUri: r.redirectUri ?? null,
      rd: r.rd ?? null, stateHash: r.forward ? sha256(req.body.request) : null, authTime: Math.floor(Date.now() / 1000),
    });
    audit(req, 'sso.login.success', { target: target(client.id) });
    let url;
    if (r.forward) url = new URL(`${client.appUrl}/_ologicos/${client.id}/callback`);
    else {
      url = new URL(r.redirectUri);
      url.searchParams.set('iss', iss);
      if (r.state !== null) url.searchParams.set('state', r.state);
    }
    url.searchParams.set('code', code);
    return { redirect: url.toString() };
  }));

  app.get('/api/system/idp/info', { preHandler: admin }, async () => ({ licensed: service.licensed(), issuer: service.issuer() }));
  app.get('/api/system/idp/clients', { preHandler: admin }, async () => (await service.repo.clients.list()).map(service.clientView));

  app.post('/api/system/idp/clients', { preHandler: [admin, licensedOnly], schema: { body: { ...clientBody, required: ['name', 'type'] } } }, async (req, reply) => run(reply, async () => {
    const r = await service.createClient(req.body);
    audit(req, 'sso.client.create', { target: target(r.client.id) });
    return reply.code(201).send(r);
  }));

  app.patch('/api/system/idp/clients/:id', { preHandler: [admin, licensedOnly], schema: { params: idParams, body: clientBody } }, async (req, reply) => run(reply, async () => {
    const r = await service.updateClient(req.params.id, req.body);
    audit(req, 'sso.client.update', { target: target(req.params.id), meta: { fields: Object.keys(req.body) } });
    return r;
  }));

  app.post('/api/system/idp/clients/:id/secret', { preHandler: [admin, licensedOnly], schema: { params: idParams } }, async (req, reply) => run(reply, async () => {
    const r = await service.regenerateSecret(req.params.id);
    audit(req, 'sso.client.secret', { target: target(req.params.id) });
    return r;
  }));

  // Sans garde de licence : une application reste supprimable après expiration.
  app.delete('/api/system/idp/clients/:id', { preHandler: admin, schema: { params: idParams } }, async (req, reply) => run(reply, async () => {
    await service.removeClient(req.params.id);
    audit(req, 'sso.client.delete', { target: target(req.params.id) });
    return { ok: true };
  }));
}
