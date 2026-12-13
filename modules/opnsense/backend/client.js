// Client OPNsense : tout passe par ctx.connectors.rest. La cible est reconstruite à CHAQUE appel
// depuis la config de l'instance (secrets déjà déchiffrés par ctx.getInstance) ; rien n'est mémorisé.
const HOST = /^(?!-)[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^[0-9a-fA-F:]{2,45}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SERVICE = /^[A-Za-z0-9_.-]{1,64}$/;

export class OpnError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

export function baseUrlOf(cfg) {
  const host = typeof cfg.host === 'string' ? cfg.host.trim() : '';
  const port = cfg.port === undefined || cfg.port === '' ? 443 : Number(cfg.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new OpnError('invalid_target');
  if (HOST.test(host)) return `https://${host}:${port}/api/`;
  if (IPV6.test(host)) return `https://[${host}]:${port}/api/`;
  throw new OpnError('invalid_target');
}

/** Crée un client lié à une configuration d'instance (host, port, apiKey, apiSecret, ignoreSslErrors). */
export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  if (!cfg.apiKey || !cfg.apiSecret) throw new OpnError('AUTH');
  const call = async (method, path, json) => {
    if (signal?.aborted) throw new OpnError('TIMEOUT');
    let res;
    try {
      res = await ctx.connectors.rest.request({
        baseUrl, path, method, json, timeoutMs, maxBytes: 4 * 1024 * 1024,
        insecure: cfg.ignoreSslErrors !== false,
        auth: { type: 'basic', username: String(cfg.apiKey), password: String(cfg.apiSecret) },
      });
    } catch (e) {
      throw new OpnError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
    if (res.status === 401 || res.status === 403) throw new OpnError('AUTH', res.status);
    if (res.status === 404) throw new OpnError('NOT_FOUND', 404);
    if (res.status >= 400) throw new OpnError(`http_${res.status}`, res.status);
    if (typeof res.body !== 'object' || res.body === null) throw new OpnError('PROTOCOL', res.status);
    return res.body;
  };
  return {
    get: (path) => call('GET', path),
    post: (path, json = {}) => call('POST', path, json),
  };
}
