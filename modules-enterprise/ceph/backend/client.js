// Client Ceph Manager (dashboard REST) : tout passe par ctx.connectors.rest. Le jeton est obtenu par
// POST /api/auth (fournisseur `token` du connecteur : cache + un seul renouvellement sur 401).
// Le mot de passe est lu depuis la config déchiffrée à chaque appel ; il n'est jamais mémorisé ni journalisé.
import { CephError, baseUrlOf } from './validate.js';

const ACCEPT = 'application/vnd.ceph.api.v1.0+json';

export function createClient(instance, ctx, { timeoutMs = 15_000 } = {}) {
  const cfg = instance.config ?? {};
  const baseUrl = baseUrlOf(cfg);
  if (!cfg.username || !cfg.password) throw new CephError('AUTH');
  const insecure = cfg.ignoreSslErrors === true;
  const common = { baseUrl, timeoutMs, maxBytes: 16 * 1024 * 1024, insecure, ...(cfg.caCert ? { ca: cfg.caCert } : {}) };
  const headers = { accept: ACCEPT };

  const provider = {
    key: `ceph:${instance.id}:${baseUrl}`,
    ttlMs: 8 * 3600_000 - 60_000, // le jeton du dashboard vit 8 h par défaut
    fetch: async () => {
      const res = await ctx.connectors.rest.request({
        ...common, path: 'api/auth', method: 'POST', headers,
        json: { username: cfg.username, password: cfg.password },
      });
      if (res.status === 400 || res.status === 401 || res.status === 403) throw new CephError('AUTH', res.status);
      if (!res.ok || !res.body?.token) throw new CephError('PROTOCOL', res.status);
      return { token: res.body.token };
    },
  };

  const call = async (method, path, { body, query } = {}) => {
    let res;
    try {
      res = await ctx.connectors.rest.request({
        ...common, path, method, query, headers, ...(body !== undefined ? { json: body } : {}),
        auth: { type: 'token', provider },
      });
    } catch (e) {
      throw new CephError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
    if (res.status === 401) throw new CephError('AUTH', 401);
    if (res.status === 403) throw new CephError('FORBIDDEN', 403);
    if (res.status === 404) throw new CephError('NOT_FOUND', 404);
    if (res.status === 400 || res.status === 422) throw new CephError('invalid_request', res.status);
    if (res.status >= 400) throw new CephError(`http_${res.status}`, res.status);
    return res.body ?? null;
  };

  return {
    get: (path, query) => call('GET', path, { query }),
    post: (path, body = {}, query) => call('POST', path, { body, query }),
    put: (path, body = {}) => call('PUT', path, { body }),
    del: (path, query) => call('DELETE', path, { query }),
  };
}

/** Encode un segment d'URL (ex. `pool/image` → `pool%2Fimage`). */
export const seg = (v) => encodeURIComponent(String(v));
