// Client Immich : tout passe par ctx.connectors.rest (en-tête x-api-key). La cible est reconstruite à CHAQUE appel
// depuis la config de l'instance (clé déjà déchiffrée par ctx.getInstance) ; rien n'est mémorisé ni journalisé.
export class ImmichError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

/** `http(s)://hôte[:port][/préfixe]` sans identifiants, requête ni fragment. Retourne une base terminée par `/`. */
export function baseUrlOf(cfg) {
  const raw = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.trim() : '';
  let u;
  try { u = new URL(raw); } catch { throw new ImmichError('invalid_target'); }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw new ImmichError('invalid_target');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/`;
}

/** Crée un client lié à une configuration d'instance (baseUrl, apiKey, ignoreSslErrors). */
export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  const key = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
  if (!key || key === '********') throw new ImmichError('AUTH');
  const auth = { type: 'header', name: 'x-api-key', value: key };

  const call = async (method, path, { query, json } = {}) => {
    if (signal?.aborted) throw new ImmichError('TIMEOUT');
    let res;
    try {
      // `path` toujours relatif (sans « / » initial) : le préfixe éventuel de baseUrl est conservé.
      res = await ctx.connectors.rest.request({
        baseUrl, path: path.replace(/^\/+/, ''), method, query, json, timeoutMs, maxBytes: 8 * 1024 * 1024, auth,
        insecure: cfg.ignoreSslErrors !== false,
      });
    } catch (e) {
      throw new ImmichError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
    if (res.status === 401) throw new ImmichError('AUTH', 401);
    if (res.status === 403) throw new ImmichError('FORBIDDEN', 403);
    if (res.status === 404) throw new ImmichError('NOT_FOUND', 404);
    if (res.status === 400 || res.status === 422) throw new ImmichError('invalid_request', res.status);
    if (res.status >= 400) throw new ImmichError(`http_${res.status}`, res.status);
    return res;
  };

  return {
    /** Corps JSON (objet ou tableau) ou lève PROTOCOL. */
    json: async (path, query) => {
      const { body } = await call('GET', path, { query });
      if (typeof body !== 'object' || body === null) throw new ImmichError('PROTOCOL');
      return body;
    },
    /** Requête modificatrice ; renvoie le corps JSON s'il y en a un. */
    send: async (method, path, { query, json } = {}) => {
      const { body } = await call(method, path, { query, json });
      return typeof body === 'object' && body !== null ? body : null;
    },
    /** Action sans corps utile. */
    act: async (method, path, opts = {}) => { await call(method, path, opts); return { ok: true }; },
  };
}
