// Client Plex : tout passe par ctx.connectors.rest (en-tête X-Plex-Token). La cible est reconstruite à CHAQUE appel
// depuis la config de l'instance (jeton déjà déchiffré par ctx.getInstance) ; rien n'est mémorisé ni journalisé.
export class PlexError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

/** `http(s)://hôte[:port][/préfixe]` sans identifiants, requête ni fragment. Retourne une base terminée par `/`. */
export function baseUrlOf(cfg) {
  const raw = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.trim() : '';
  let u;
  try { u = new URL(raw); } catch { throw new PlexError('invalid_target'); }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw new PlexError('invalid_target');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/`;
}

const IMG = /^image\/(jpeg|png|webp)\b/i;

/** Crée un client lié à une configuration d'instance (baseUrl, plexToken, ignoreSslErrors). */
export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  const token = typeof cfg.plexToken === 'string' ? cfg.plexToken.trim() : '';
  if (!token || token === '********') throw new PlexError('AUTH');
  const auth = { type: 'header', name: 'X-Plex-Token', value: token };
  const headers = { accept: 'application/json', 'x-plex-client-identifier': 'ologicos-plex', 'x-plex-product': 'OlogicOS' };

  const call = async (method, path, { query, maxBytes = 8 * 1024 * 1024, responseType } = {}) => {
    if (signal?.aborted) throw new PlexError('TIMEOUT');
    let res;
    try {
      // `path` toujours relatif (sans « / » initial) : le préfixe éventuel de baseUrl est conservé.
      res = await ctx.connectors.rest.request({
        baseUrl, path: path.replace(/^\/+/, ''), method, query, timeoutMs, maxBytes, auth, headers, responseType,
        insecure: cfg.ignoreSslErrors !== false,
      });
    } catch (e) {
      throw new PlexError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
    if (res.status === 401) throw new PlexError('AUTH', 401);
    if (res.status === 403) throw new PlexError('FORBIDDEN', 403);
    if (res.status === 404) throw new PlexError('NOT_FOUND', 404);
    if (res.status === 400) throw new PlexError('invalid_request', 400);
    if (res.status >= 400) throw new PlexError(`http_${res.status}`, res.status);
    return res;
  };

  return {
    /** Retourne `MediaContainer` (objet) ou lève PROTOCOL. */
    container: async (path, query) => {
      const { body } = await call('GET', path, { query });
      const c = body?.MediaContainer;
      if (typeof c !== 'object' || c === null) throw new PlexError('PROTOCOL');
      return c;
    },
    /** Action (GET/PUT sans corps utile). */
    act: async (method, path, query) => { await call(method, path, { query }); return { ok: true }; },
    /** Image redimensionnée par le transcodeur photo de Plex → { contentType, data: Buffer }. */
    image: async (path, query) => {
      const { body, headers: h } = await call('GET', path, { query, maxBytes: 512 * 1024, responseType: 'buffer' });
      const contentType = String(h['content-type'] ?? '');
      if (!IMG.test(contentType) || !Buffer.isBuffer(body) || !body.length) throw new PlexError('PROTOCOL');
      return { contentType: contentType.split(';')[0].toLowerCase(), data: body };
    },
  };
}
