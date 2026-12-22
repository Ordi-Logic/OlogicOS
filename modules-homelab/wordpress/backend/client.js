// Client de l'API REST WordPress (/wp-json/wp/v2/) : tout passe par ctx.connectors.rest (Basic Auth, pas de redirection suivie).
// L'Application Password vient de la config d'instance (déjà déchiffrée par ctx.getInstance) ; il n'est jamais journalisé ni renvoyé.
// Les erreurs distantes sont réduites à des codes bornés : aucun corps ni message WordPress n'est exposé.
export class WpError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

const MASK = '********';
export const DEFAULT_TIMEOUT = 10_000;
export const POST_STATUS = ['publish', 'draft', 'pending', 'private', 'future', 'trash', 'any'];
export const COMMENT_STATUS = ['hold', 'approve', 'spam', 'trash'];
export const PLUGIN_RE = /^[\w.-]+(\/[\w.-]+)?$/;

/** Normalise l'URL du site : http(s) seulement, sans identifiants, sans query/fragment. Les IP privées sont permises (LAN). */
export function normalizeBaseUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? '').trim()); } catch { throw new WpError('invalid_url'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new WpError('invalid_url');
  if (u.username || u.password || !u.hostname) throw new WpError('invalid_url');
  const path = u.pathname.replace(/\/+$/, '');
  if (path.includes('..')) throw new WpError('invalid_url');
  return `${u.origin}${path}/`;
}

/** Traduit un statut HTTP WordPress (et le code applicatif `code` du corps) en code borné. */
export function mapError(status, body) {
  const wp = typeof body?.code === 'string' ? body.code : '';
  if (status === 401) return 'AUTH';
  if (status === 403) return /invalid_username|incorrect_password|application_passwords/.test(wp) ? 'AUTH' : 'FORBIDDEN';
  if (status === 404) return wp === 'rest_no_route' ? 'REST_DISABLED' : 'NOT_FOUND';
  if (status === 400 || status === 422) return 'invalid_request';
  if (status === 429) return 'RATE_LIMIT';
  if (status >= 500) return `http_${status}`;
  return `http_${status}`;
}

const connectorCode = (e) => {
  const c = String(e?.code ?? '');
  if (/TIMEOUT|ETIMEDOUT|UND_ERR_(HEADERS|BODY)_TIMEOUT/i.test(c) || e?.name === 'TimeoutError') return 'TIMEOUT';
  if (c === 'INVALID_TARGET') return 'invalid_url';
  if (/TLS|CERT|SSL/i.test(c)) return 'TLS';
  return 'UNREACHABLE';
};

const num = (v) => { const n = Number(Array.isArray(v) ? v[0] : v); return Number.isFinite(n) ? n : null; };

/**
 * Client lié à une configuration { baseUrl, username, appPassword, timeoutMs }.
 * - `call(method, path, { query, json })` → `{ data, total, totalPages, ms }` ou WpError(code)
 */
export function createClient(cfg, ctx, { signal } = {}) {
  const username = typeof cfg.username === 'string' ? cfg.username.trim() : '';
  const password = typeof cfg.appPassword === 'string' ? cfg.appPassword : '';
  if (!username || !password || password === MASK || username === MASK) throw new WpError('AUTH');
  if (/[\u0000-\u001F]/.test(username + password) || username.length > 120 || password.length > 256) throw new WpError('AUTH');
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  const timeoutMs = Math.min(Math.max(Number(cfg.timeoutMs) || DEFAULT_TIMEOUT, 1000), 60_000);

  const call = async (method, path, { query, json } = {}) => {
    if (path.startsWith('/') || path.includes('..') || path.includes('//')) throw new WpError('invalid_request');
    if (signal?.aborted) throw new WpError('TIMEOUT');
    let res;
    try {
      res = await ctx.connectors.rest.request({
        baseUrl, path: `wp-json/wp/v2/${path}`, method, query, json, timeoutMs, maxBytes: 4 * 1024 * 1024,
        headers: { accept: 'application/json' }, auth: { type: 'basic', username, password },
      });
    } catch (e) { throw new WpError(connectorCode(e)); }
    if (res.status >= 400) throw new WpError(mapError(res.status, res.body), res.status);
    // JSON invalide / page HTML (site sans REST API) : le connecteur renvoie une chaîne.
    if (typeof res.body !== 'object' || res.body === null) throw new WpError('BAD_JSON', res.status);
    return { data: res.body, total: num(res.headers?.['x-wp-total']), totalPages: num(res.headers?.['x-wp-totalpages']), ms: res.ms ?? null };
  };

  /** Compte via l'en-tête X-WP-Total (1 élément téléchargé au plus). */
  const count = async (path, query = {}) => {
    const r = await call('GET', path, { query: { ...query, per_page: 1, _fields: 'id' } });
    return r.total ?? (Array.isArray(r.data) ? r.data.length : 0);
  };

  return { call, count };
}
