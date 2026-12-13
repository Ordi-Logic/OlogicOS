// Client REST unifié (PBS, PVE, TrueNAS) : tout passe par ctx.connectors.rest. La cible est reconstruite à CHAQUE
// appel depuis la config de l'instance (secret déjà déchiffré par ctx.getInstance) ; rien n'est mémorisé.
import { BkError, SECRET, TOKEN_ID } from './validate.js';

export { BkError };

const PREFIX = { pbs: '/api2/json/', 'pve-backup': '/api2/json/', 'truenas-sync': '/api/v2.0/' };

/** `http(s)://hôte[:port][/préfixe]` sans identifiants ni requête ; le suffixe d'API éventuel est retiré. */
export function baseUrlOf(cfg) {
  const prefix = PREFIX[cfg.providerType];
  if (!prefix) throw new BkError('invalid_provider');
  let u;
  try { u = new URL(String(cfg.baseUrl ?? '').trim()); } catch { throw new BkError('invalid_target'); }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw new BkError('invalid_target');
  const path = u.pathname.replace(/\/+$/, '').replace(/\/api2\/json$|\/api\/v2\.0$/, '');
  return `${u.origin}${path}${prefix}`;
}

function authOf(cfg) {
  if (!cfg.apiTokenSecret) throw new BkError('AUTH');
  const secret = String(cfg.apiTokenSecret);
  if (cfg.providerType === 'truenas-sync') return { type: 'bearer', token: secret };
  if (!cfg.apiTokenId) throw new BkError('AUTH');
  if (!TOKEN_ID.test(String(cfg.apiTokenId)) || !SECRET.test(secret)) throw new BkError('invalid_token');
  // PBS : « PBSAPIToken=id:secret » (deux-points) ; PVE : « PVEAPIToken=id=secret ».
  const value = cfg.providerType === 'pbs' ? `PBSAPIToken=${cfg.apiTokenId}:${secret}` : `PVEAPIToken=${cfg.apiTokenId}=${secret}`;
  return { type: 'header', name: 'Authorization', value };
}

/** Client lié à une configuration d'instance (providerType, baseUrl, apiTokenId, apiTokenSecret, ignoreSslErrors). */
export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  const auth = authOf(cfg);
  const proxmoxStyle = cfg.providerType !== 'truenas-sync';
  const call = async (method, path, body, query) => {
    if (signal?.aborted) throw new BkError('TIMEOUT');
    let res;
    try {
      res = await ctx.connectors.rest.request({
        baseUrl, path, method, query, timeoutMs, maxBytes: 16 * 1024 * 1024, auth,
        ...(body !== undefined ? { json: body } : {}),
        insecure: cfg.ignoreSslErrors !== false,
      });
    } catch (e) { throw new BkError(e.code ?? 'CONNECT'); } // code du connecteur, jamais le message brut
    if (res.status === 401) throw new BkError('AUTH', 401);
    if (res.status === 403) throw new BkError('FORBIDDEN', 403);
    if (res.status === 404 || res.status === 405) throw new BkError('NOT_FOUND', res.status);
    if (res.status === 400 || res.status === 422) throw new BkError('invalid_request', res.status);
    if (res.status >= 400) throw new BkError(`http_${res.status}`, res.status);
    if (!proxmoxStyle) return res.body;
    if (typeof res.body !== 'object' || res.body === null || !('data' in res.body)) throw new BkError('PROTOCOL', res.status);
    return res.body.data;
  };
  return {
    get: (path, query) => call('GET', path, undefined, query),
    post: (path, body = {}) => call('POST', path, body),
  };
}
