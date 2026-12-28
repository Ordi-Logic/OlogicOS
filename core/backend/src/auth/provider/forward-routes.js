import { TTL, sha256, sameHash, safePath, idpError } from './service.js';

/**
 * Forward-auth : le reverse proxy d'une application sans SSO interroge `verify` à chaque requête et lui transmet
 * l'identité en en-têtes. La connexion passe par `/_ologicos/<id>/…`, servi par OlogicOS **sur le domaine de
 * l'application** (routé par le proxy) : le cookie est propre à ce domaine, rien n'est partagé avec le domaine parent.
 */
const limit = (max) => ({ rateLimit: { max, timeWindow: '1 minute' } });
const params = { type: 'object', properties: { clientId: { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9-]+$' } } };
const cookieName = (client) => `ologicos_fa_${client.id.slice(0, 8)}`;
const stateCookie = (client) => `${cookieName(client)}_state`;
const basePath = (client) => `/_ologicos/${client.id}`;
/** En-tête HTTP : octets UTF-8, sans caractères de contrôle. */
const header = (v) => Buffer.from(String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ''), 'utf8').toString('latin1');

export async function forwardRoutes(app, { service, locks, audit }) {
  const forwardClient = async (id) => {
    const c = await service.activeClient(id);
    return c?.type === 'forward' ? c : null;
  };
  const cookieOptions = (client) => ({ httpOnly: true, sameSite: 'lax', secure: client.appUrl.startsWith('https:') });
  const guard = async (_req, reply) => { try { service.ready(); } catch (e) { if (!e.status) throw e; return reply.code(e.status).send({ error: e.code }); } return undefined; };

  app.get('/api/idp/forward/verify/:clientId', {
    preHandler: guard,
    schema: { params, querystring: { type: 'object', properties: { redirect: { type: 'string', maxLength: 1 } } } },
  }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const client = await forwardClient(req.params.clientId);
    if (!client) return reply.code(403).send({ error: 'forbidden' });
    const token = req.cookies?.[cookieName(client)];
    const grant = token ? await service.find('forward', token) : null;
    if (grant && grant.clientId === client.id && !(await locks.modeOf(grant.sid))) {
      const user = await service.userOf(grant, client);
      if (user) {
        const p = await service.profile(user);
        return reply.headers({
          'remote-user': header(p.preferredUsername), 'remote-email': header(p.email), 'remote-name': header(p.name),
          'remote-groups': header(p.groups.map((g) => g.replaceAll(',', ' ')).join(',')),
        }).code(200).send();
      }
    }
    const uri = safePath(req.headers['x-forwarded-uri'] ?? req.headers['x-original-uri']);
    const login = `${client.appUrl}${basePath(client)}/start?rd=${encodeURIComponent(uri)}`;
    // Traefik et Caddy relaient la redirection telle quelle ; Nginx (`auth_request`) attend un 401.
    if (req.query.redirect === '1') return reply.redirect(login);
    return reply.code(401).header('location', login).send({ error: 'unauthorized' });
  });

  app.get('/_ologicos/:clientId/start', {
    preHandler: guard, config: limit(300),
    schema: { params, querystring: { type: 'object', properties: { rd: { type: 'string', maxLength: 2048 } } } },
  }, async (req, reply) => {
    const client = await forwardClient(req.params.clientId);
    if (!client) return reply.code(404).send({ error: 'not_found' });
    // L'état lie le retour à ce navigateur (pas de connexion imposée par un tiers).
    const state = await service.issue('request', { clientId: client.id, rd: safePath(req.query.rd), forward: true });
    reply.setCookie(stateCookie(client), state, { ...cookieOptions(client), path: basePath(client), maxAge: TTL.request });
    return reply.header('cache-control', 'no-store').redirect(`${service.issuer()}/authorize?request=${state}`);
  });

  app.get('/_ologicos/:clientId/callback', {
    preHandler: guard, config: limit(300),
    schema: { params, querystring: { type: 'object', properties: { code: { type: 'string', maxLength: 128 } } } },
  }, async (req, reply) => {
    const client = await forwardClient(req.params.clientId);
    if (!client) return reply.code(404).send({ error: 'not_found' });
    const state = req.cookies?.[stateCookie(client)];
    reply.clearCookie(stateCookie(client), { path: basePath(client) });
    const claimed = req.query.code ? await service.claim('code', req.query.code) : null;
    const grant = claimed && !claimed.reused && claimed.grant.clientId === client.id ? claimed.grant : null;
    if (!grant || !state || !sameHash(sha256(state), grant.stateHash) || !(await service.userOf(grant, client))) {
      if (claimed) await service.dropFamily(claimed.grant.family);
      audit(req, 'sso.forward.failure', { outcome: 'failure', target: { type: 'sso_client', id: client.id } });
      return reply.code(403).send({ error: 'forbidden' });
    }
    const token = await service.issue('forward', { clientId: client.id, userId: grant.userId, tv: grant.tv, sid: grant.sid, family: grant.family });
    reply.setCookie(cookieName(client), token, { ...cookieOptions(client), path: '/', maxAge: TTL.forward });
    return reply.header('cache-control', 'no-store').redirect(new URL(`${client.appUrl}${safePath(grant.rd)}`).toString());
  });

  app.get('/_ologicos/:clientId/logout', { preHandler: guard, schema: { params } }, async (req, reply) => {
    const client = await forwardClient(req.params.clientId);
    if (!client) return reply.code(404).send({ error: 'not_found' });
    const token = req.cookies?.[cookieName(client)];
    if (token) await service.drop('forward', token);
    reply.clearCookie(cookieName(client), { path: '/' });
    return reply.redirect(`${service.issuer()}/`);
  });
}
