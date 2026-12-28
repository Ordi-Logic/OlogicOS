import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import { TTL, sha256, sameHash, idpError } from './service.js';

/**
 * Endpoints OpenID Connect (flux « authorization code » + PKCE S256). Publics : chacun vérifie lui-même
 * l'application, le code ou le jeton. Aucun secret ni détail interne dans les réponses d'erreur.
 */
const SCOPES = ['openid', 'profile', 'email', 'groups', 'offline_access'];
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const str = { type: 'string', maxLength: 2048 };
const limit = (max) => ({ rateLimit: { max, timeWindow: '1 minute' } });
const pkceOk = (verifier, challenge) => VERIFIER_RE.test(verifier ?? '') && sameHash(createHash('sha256').update(verifier).digest('base64url'), challenge);

const withQuery = (base, params) => {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, v);
  return u.toString();
};

export async function oidcRoutes(app, { service, keys, audit }) {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body))));

  const fail = (reply, e) => {
    if (!e.status) throw e;
    return reply.code(e.status).send({ error: e.code });
  };
  const guard = async (_req, reply) => { try { service.ready(); } catch (e) { return fail(reply, e); } return undefined; };
  const noStore = (reply) => reply.header('cache-control', 'no-store').header('pragma', 'no-cache');

  app.get('/.well-known/openid-configuration', { preHandler: guard }, async () => {
    const iss = service.issuer();
    return {
      issuer: iss,
      authorization_endpoint: `${iss}/oauth/authorize`,
      token_endpoint: `${iss}/oauth/token`,
      userinfo_endpoint: `${iss}/oauth/userinfo`,
      jwks_uri: `${iss}/oauth/jwks`,
      end_session_endpoint: `${iss}/oauth/logout`,
      revocation_endpoint: `${iss}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      scopes_supported: SCOPES,
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
      code_challenge_methods_supported: ['S256'],
      claims_supported: ['sub', 'email', 'email_verified', 'name', 'preferred_username', 'locale', 'groups', 'ologicos_role'],
    };
  });

  app.get('/oauth/jwks', { preHandler: guard }, async () => keys.jwks());

  app.get('/oauth/authorize', {
    preHandler: guard, config: limit(120),
    schema: { querystring: { type: 'object', properties: { client_id: str, redirect_uri: str, response_type: str, scope: str, state: str, nonce: str, code_challenge: str, code_challenge_method: str, prompt: str } } },
  }, async (req, reply) => {
    const q = req.query;
    const client = await service.activeClient(q.client_id);
    // Application ou adresse de retour inconnue : jamais de redirection (redirecteur ouvert).
    if (!client || client.type === 'forward') return reply.code(400).send({ error: 'invalid_client' });
    if (!client.redirectUris.includes(q.redirect_uri)) return reply.code(400).send({ error: 'invalid_redirect_uri' });
    const back = (error) => reply.redirect(withQuery(q.redirect_uri, { error, state: q.state, iss: service.issuer() }));
    if (q.response_type !== 'code') return back('unsupported_response_type');
    const scope = String(q.scope ?? '').split(' ').filter((s) => SCOPES.includes(s));
    if (!scope.includes('openid')) return back('invalid_scope');
    if (q.code_challenge ? q.code_challenge_method !== 'S256' || !CHALLENGE_RE.test(q.code_challenge) : client.type === 'public') return back('invalid_request');
    // Le serveur ne voit pas la session ici (cookie limité à /api/auth) : pas de connexion silencieuse.
    if (q.prompt === 'none') return back('login_required');
    const id = await service.issue('request', { clientId: client.id, redirectUri: q.redirect_uri, scope: scope.join(' '), state: q.state ?? null, nonce: q.nonce ?? null, challenge: q.code_challenge ?? null });
    return noStore(reply).redirect(`${service.issuer()}/authorize?request=${id}`);
  });

  /** Authentification de l'application (Basic, corps, ou aucune pour un client public). */
  async function authenticateClient(req) {
    let id = req.body?.client_id; let secret = req.body?.client_secret;
    const header = req.headers.authorization ?? '';
    if (header.startsWith('Basic ')) {
      const raw = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const i = raw.indexOf(':');
      if (i > 0) {
        try { id = decodeURIComponent(raw.slice(0, i)); secret = decodeURIComponent(raw.slice(i + 1)); } catch { throw idpError('invalid_client', 401); }
      }
    }
    const client = await service.activeClient(id);
    if (!client || client.type === 'forward') throw idpError('invalid_client', 401);
    if (client.type === 'confidential' && !(secret && sameHash(sha256(secret), client.secretHash))) throw idpError('invalid_client', 401);
    return client;
  }

  async function tokenResponse({ client, user, grant }) {
    const bound = { clientId: client.id, userId: grant.userId, tv: grant.tv, sid: grant.sid, scope: grant.scope, family: grant.family };
    const accessToken = await service.issue('access', bound);
    const claims = await service.claimsFor(user, client, grant.scope);
    const idToken = await keys.sign({ ...claims, ...(grant.nonce ? { nonce: grant.nonce } : {}), auth_time: grant.authTime }, { issuer: service.issuer(), audience: client.id, expiresIn: `${TTL.access}s` });
    const offline = grant.scope.split(' ').includes('offline_access');
    return {
      access_token: accessToken, token_type: 'Bearer', expires_in: TTL.access, id_token: idToken, scope: grant.scope,
      ...(offline ? { refresh_token: await service.issue('refresh', { ...bound, authTime: grant.authTime }) } : {}),
    };
  }

  app.post('/oauth/token', { preHandler: guard, config: limit(300), bodyLimit: 16 * 1024 }, async (req, reply) => {
    noStore(reply);
    try {
      const body = req.body ?? {};
      const client = await authenticateClient(req);
      const kind = { authorization_code: 'code', refresh_token: 'refresh' }[body.grant_type];
      if (!kind) throw idpError('unsupported_grant_type');
      const token = kind === 'code' ? body.code : body.refresh_token;
      const claimed = token ? await service.claim(kind, token) : null;
      if (!claimed || claimed.grant.clientId !== client.id) throw idpError('invalid_grant');
      const { grant, reused } = claimed;
      // Code ou refresh rejoué : tous les jetons issus de cette connexion sont retirés.
      if (reused) { await service.dropFamily(grant.family); audit(req, 'sso.token.reuse', { outcome: 'failure', target: { type: 'sso_client', id: client.id } }); throw idpError('invalid_grant'); }
      if (kind === 'code' && (grant.redirectUri !== body.redirect_uri || (grant.challenge ? !pkceOk(body.code_verifier, grant.challenge) : body.code_verifier !== undefined))) throw idpError('invalid_grant');
      const user = await service.userOf(grant, client);
      if (!user) { await service.dropFamily(grant.family); throw idpError('invalid_grant'); }
      return await tokenResponse({ client, user, grant });
    } catch (e) {
      if (e.status === 401) reply.header('www-authenticate', 'Basic realm="OlogicOS"');
      return fail(reply, e);
    }
  });

  const userinfo = async (req, reply) => {
    noStore(reply);
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : req.body?.access_token;
    const grant = token ? await service.find('access', token) : null;
    const client = grant ? await service.activeClient(grant.clientId) : null;
    const user = client ? await service.userOf(grant, client) : null;
    if (!user) return reply.code(401).header('www-authenticate', 'Bearer error="invalid_token"').send({ error: 'invalid_token' });
    return service.claimsFor(user, client, grant.scope);
  };
  app.get('/oauth/userinfo', { preHandler: guard }, userinfo);
  app.post('/oauth/userinfo', { preHandler: guard }, userinfo);

  app.post('/oauth/revoke', { preHandler: guard, config: limit(60) }, async (req, reply) => {
    try {
      const client = await authenticateClient(req);
      const token = req.body?.token;
      for (const kind of token ? ['refresh', 'access'] : []) {
        const grant = await service.find(kind, token);
        if (grant?.clientId !== client.id) continue;
        if (kind === 'refresh') await service.dropFamily(grant.family); else await service.drop(kind, token);
      }
      return noStore(reply).send({});
    } catch (e) { return fail(reply, e); }
  });

  // Fin de session côté application. La session OlogicOS elle-même reste ouverte (son cookie n'est pas envoyé ici).
  app.get('/oauth/logout', {
    preHandler: guard, config: limit(30),
    schema: { querystring: { type: 'object', properties: { client_id: str, id_token_hint: { type: 'string', maxLength: 8192 }, post_logout_redirect_uri: str, state: str } } },
  }, async (req, reply) => {
    const q = req.query;
    let clientId = q.client_id;
    // Sert seulement à retrouver l'application : rien n'est accordé ni révoqué sur la foi de ce jeton.
    if (!clientId && q.id_token_hint) { try { clientId = String(decodeJwt(q.id_token_hint).aud); } catch { /* indice illisible */ } }
    const client = await service.activeClient(clientId);
    if (client && client.postLogoutRedirectUris.includes(q.post_logout_redirect_uri)) return reply.redirect(withQuery(q.post_logout_redirect_uri, { state: q.state }));
    return reply.redirect(`${service.issuer()}/`);
  });
}
