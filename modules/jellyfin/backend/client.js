// Client Jellyfin : tout passe par ctx.connectors.rest (en-tête X-Emby-Token). La cible est reconstruite à CHAQUE appel
// depuis la config de l'instance (clé déjà déchiffrée par ctx.getInstance) ; rien n'est mémorisé ni journalisé.
export class JellyfinError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

/** `http(s)://hôte[:port][/préfixe]` sans identifiants, requête ni fragment. Retourne une base terminée par `/`. */
export function baseUrlOf(cfg) {
  const raw = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.trim() : '';
  let u;
  try { u = new URL(raw); } catch { throw new JellyfinError('invalid_target'); }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw new JellyfinError('invalid_target');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/`;
}

const IMG = /^image\/(jpeg|png|webp)\b/i;

/** Crée un client lié à une configuration d'instance (baseUrl, apiKey, ignoreSslErrors). */
export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  const key = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
  if (!key || key === '********') throw new JellyfinError('AUTH');
  const auth = { type: 'header', name: 'X-Emby-Token', value: key };

  const call = async (method, path, { query, json, maxBytes = 8 * 1024 * 1024, responseType } = {}) => {
    if (signal?.aborted) throw new JellyfinError('TIMEOUT');
    let res;
    try {
      // `path` toujours relatif (sans « / » initial) : le préfixe éventuel de baseUrl est conservé.
      res = await ctx.connectors.rest.request({
        baseUrl, path: path.replace(/^\/+/, ''), method, query, json, timeoutMs, maxBytes, auth, responseType,
        insecure: cfg.ignoreSslErrors !== false,
      });
    } catch (e) {
      throw new JellyfinError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
    if (res.status === 401) throw new JellyfinError('AUTH', 401);
    if (res.status === 403) throw new JellyfinError('FORBIDDEN', 403);
    if (res.status === 404) throw new JellyfinError('NOT_FOUND', 404);
    if (res.status === 400) throw new JellyfinError('invalid_request', 400);
    if (res.status >= 400) throw new JellyfinError(`http_${res.status}`, res.status);
    return res;
  };

  return {
    /** Corps JSON (objet ou tableau) ou lève PROTOCOL. */
    json: async (path, query) => {
      const { body } = await call('GET', path, { query });
      if (typeof body !== 'object' || body === null) throw new JellyfinError('PROTOCOL');
      return body;
    },
    /** Action (POST sans corps utile). */
    act: async (method, path, { query, json } = {}) => { await call(method, path, { query, json }); return { ok: true }; },
    /** Image redimensionnée par Jellyfin → { contentType, data: Buffer }. */
    image: async (path, query) => {
      const { body, headers: h } = await call('GET', path, { query, maxBytes: 512 * 1024, responseType: 'buffer' });
      const contentType = String(h['content-type'] ?? '');
      if (!IMG.test(contentType) || !Buffer.isBuffer(body) || !body.length) throw new JellyfinError('PROTOCOL');
      return { contentType: contentType.split(';')[0].toLowerCase(), data: body };
    },
  };
}
