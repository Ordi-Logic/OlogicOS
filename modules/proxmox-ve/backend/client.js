// Client Proxmox VE : tout passe par ctx.connectors.rest. La cible est reconstruite à CHAQUE appel
// depuis la config de l'instance (secret déjà déchiffré par ctx.getInstance) ; rien n'est mémorisé.
const HOST = /^(?!-)[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^[0-9a-fA-F:]{2,45}$/;
export const TOKEN_ID = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9._-]{1,64}![A-Za-z0-9._-]{1,64}$/;
const SECRET = /^[^\s\r\n]{8,200}$/;

export class ProxError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

export function baseUrlOf(cfg) {
  const host = typeof cfg.host === 'string' ? cfg.host.trim() : '';
  const port = cfg.port === undefined || cfg.port === '' ? 8006 : Number(cfg.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ProxError('invalid_target');
  if (HOST.test(host)) return `https://${host}:${port}/api2/json/`;
  if (IPV6.test(host)) return `https://[${host}]:${port}/api2/json/`;
  throw new ProxError('invalid_target');
}

/** Crée un client lié à une configuration d'instance (host, port, apiTokenId, apiTokenSecret, ignoreSslErrors). */
export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  if (!cfg.apiTokenId || !cfg.apiTokenSecret) throw new ProxError('AUTH');
  if (!TOKEN_ID.test(String(cfg.apiTokenId)) || !SECRET.test(String(cfg.apiTokenSecret))) throw new ProxError('invalid_token');
  const value = `PVEAPIToken=${cfg.apiTokenId}=${cfg.apiTokenSecret}`;
  const call = async (method, path, body, query) => {
    if (signal?.aborted) throw new ProxError('TIMEOUT');
    let res;
    try {
      res = await ctx.connectors.rest.request({
        baseUrl, path, method, query, timeoutMs, maxBytes: 8 * 1024 * 1024,
        // PVE accepte les paramètres en JSON pour POST/PUT ; DELETE sans corps.
        ...(body !== undefined ? { json: body } : {}),
        insecure: cfg.ignoreSslErrors !== false,
        auth: { type: 'header', name: 'Authorization', value },
      });
    } catch (e) {
      throw new ProxError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
    if (res.status === 401) throw new ProxError('AUTH', 401);
    if (res.status === 403) throw new ProxError('FORBIDDEN', 403);
    if (res.status === 404) throw new ProxError('NOT_FOUND', 404);
    if (res.status === 400 || res.status === 422) throw new ProxError('invalid_request', res.status);
    if (res.status >= 400) throw new ProxError(`http_${res.status}`, res.status);
    if (typeof res.body !== 'object' || res.body === null || !('data' in res.body)) throw new ProxError('PROTOCOL', res.status);
    return res.body.data;
  };
  return {
    get: (path, query) => call('GET', path, undefined, query),
    post: (path, body = {}) => call('POST', path, body),
    put: (path, body = {}) => call('PUT', path, body),
    del: (path) => call('DELETE', path),
  };
}
