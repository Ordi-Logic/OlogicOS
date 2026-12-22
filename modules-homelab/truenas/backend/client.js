// Client TrueNAS API REST v2.0 : tout passe par ctx.connectors.rest (Bearer apiKey). La cible est reconstruite à CHAQUE
// appel depuis la config de l'instance (clé déjà déchiffrée par ctx.getInstance) ; rien n'est mémorisé.
export class TnError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

/** Encode un identifiant TrueNAS pour un segment d'URL : `tank/media@daily` → `tank%2Fmedia%40daily`. */
export const enc = (id) => encodeURIComponent(String(id));

/** `http(s)://hôte[:port][/préfixe]` sans identifiants ni requête ; le suffixe `/api/v2.0` éventuel est retiré. */
export function baseUrlOf(cfg) {
  const raw = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.trim() : '';
  let u;
  try { u = new URL(raw); } catch { throw new TnError('invalid_target'); }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw new TnError('invalid_target');
  const path = u.pathname.replace(/\/+$/, '').replace(/\/api(\/v2\.0)?$/, '');
  return `${u.origin}${path}/api/v2.0/`;
}

export const isPlainHttp = (cfg) => { try { return new URL(String(cfg.baseUrl).trim()).protocol === 'http:'; } catch { return false; } };

export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  if (!cfg.apiKey) throw new TnError('AUTH');
  const auth = { type: 'bearer', token: String(cfg.apiKey) };
  const call = async (method, path, { body, query, maxBytes = 16 * 1024 * 1024 } = {}) => {
    if (signal?.aborted) throw new TnError('TIMEOUT');
    let res;
    try {
      res = await ctx.connectors.rest.request({
        baseUrl, path, method, query, timeoutMs, maxBytes, auth,
        ...(body !== undefined ? { json: body } : {}),
        insecure: cfg.ignoreSslErrors !== false,
      });
    } catch (e) { throw new TnError(e.code ?? 'CONNECT'); } // code du connecteur, jamais le message brut
    if (res.status === 401) throw new TnError('AUTH', 401);
    if (res.status === 403) throw new TnError('FORBIDDEN', 403);
    if (res.status === 404 || res.status === 405) throw new TnError('NOT_FOUND', res.status);
    if (res.status === 400 || res.status === 422) throw new TnError('invalid_request', res.status);
    if (res.status >= 400) throw new TnError(`http_${res.status}`, res.status);
    return res.body;
  };
  const arr = (v) => { if (!Array.isArray(v)) throw new TnError('PROTOCOL'); return v; };
  const obj = (v) => { if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TnError('PROTOCOL'); return v; };
  return {
    get: (path, query) => call('GET', path, { query }),
    getArray: async (path, query) => arr(await call('GET', path, { query })),
    getObject: async (path, query) => obj(await call('GET', path, { query })),
    post: (path, body) => call('POST', path, { body }),
    put: (path, body) => call('PUT', path, { body }),
    del: (path) => call('DELETE', path),
  };
}
