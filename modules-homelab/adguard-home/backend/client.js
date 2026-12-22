// Client AdGuard Home : tout passe par ctx.connectors.rest (Basic Auth). La cible est reconstruite à CHAQUE appel
// depuis la config de l'instance (mot de passe déjà déchiffré par ctx.getInstance) ; rien n'est mémorisé.
export class AdgError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

/** `http(s)://hôte[:port][/préfixe]` sans identifiants, requête ni fragment. Retourne une base terminée par `/`. */
export function baseUrlOf(cfg) {
  const raw = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.trim() : '';
  let u;
  try { u = new URL(raw); } catch { throw new AdgError('invalid_target'); }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw new AdgError('invalid_target');
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.origin}${path}/`;
}

/** Crée un client lié à une configuration d'instance (baseUrl, username, password, ignoreSslErrors). */
export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  if (!cfg.username || !cfg.password) throw new AdgError('AUTH');
  const auth = { type: 'basic', username: String(cfg.username), password: String(cfg.password) };
  const call = async (method, path, { body, query, maxBytes = 8 * 1024 * 1024 } = {}) => {
    if (signal?.aborted) throw new AdgError('TIMEOUT');
    let res;
    try {
      res = await ctx.connectors.rest.request({
        baseUrl, path: `control/${path}`, method, query, timeoutMs, maxBytes, auth,
        ...(body !== undefined ? { json: body } : {}),
        insecure: cfg.ignoreSslErrors !== false,
      });
    } catch (e) {
      throw new AdgError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
    if (res.status === 401) throw new AdgError('AUTH', 401);
    if (res.status === 403) throw new AdgError('FORBIDDEN', 403);
    if (res.status === 404 || res.status === 405) throw new AdgError('NOT_FOUND', res.status);
    if (res.status === 400 || res.status === 422) throw new AdgError('invalid_request', res.status);
    if (res.status >= 400) throw new AdgError(`http_${res.status}`, res.status);
    return res.body; // objet JSON, ou texte (« OK ») pour les actions
  };
  const obj = (v) => { if (typeof v !== 'object' || v === null) throw new AdgError('PROTOCOL'); return v; };
  return {
    get: (path, query) => call('GET', path, { query }),
    getObject: async (path, query) => obj(await call('GET', path, { query })),
    post: (path, body = {}) => call('POST', path, { body }),
    put: (path, body = {}) => call('PUT', path, { body }),
  };
}
