// Client de l'API Cloudflare v4 : tout passe par ctx.connectors.rest. Cible FIXE (aucune URL configurable : pas de SSRF).
// Le jeton vient de la config d'instance (déjà déchiffrée par ctx.getInstance) ; il n'est jamais journalisé ni renvoyé.
// Cloudflare répond { success, errors[{code,message}], result, result_info } : on ne retient que des codes bornés.
export class CfError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

export const API_BASE = 'https://api.cloudflare.com/client/v4/';
export const TRACE_URL = 'https://api.cloudflare.com/cdn-cgi/trace';
const MASK = '********';
export const ID = /^[0-9a-f]{32}$/i;
export const isId = (v) => typeof v === 'string' && ID.test(v);

/** Traduit une réponse d'erreur Cloudflare en code borné (jamais de texte distant brut). */
export function mapError(status, body) {
  // Code 1034 (HTTP 403) : limite de l'offre. Seul le texte distingue la période de la dimension ; il n'est jamais exposé.
  if (Number(body?.errors?.[0]?.code) === 1034) return /time period/i.test(String(body.errors[0].message)) ? 'period_limit' : 'plan_limit';
  if (status === 401) return 'AUTH';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 429) return 'RATE_LIMIT';
  const code = Number(body?.errors?.[0]?.code);
  if (code === 9109 || code === 6003 || code === 6111 || code === 10000) return 'AUTH';
  if (code === 81053 || code === 81057 || code === 81058) return 'duplicate_record';
  if (status === 400 || status === 422) return Number.isInteger(code) ? `cf_${code}` : 'invalid_request';
  if (status >= 500) return `http_${status}`;
  return Number.isInteger(code) ? `cf_${code}` : `http_${status}`;
}

// Espacement minimal entre deux appels d'une même instance (limite Cloudflare : 1 200 requêtes / 5 min) : file sérielle.
let GAP_MS = 120;
export const setThrottle = (ms) => { GAP_MS = ms; };
const queues = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function enqueue(key, fn, signal) {
  const q = queues.get(key) ?? { tail: Promise.resolve(), last: 0 };
  queues.set(key, q);
  const run = async () => {
    if (signal?.aborted) throw new CfError('TIMEOUT');
    const wait = q.last + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try { return await fn(); } finally { q.last = Date.now(); }
  };
  const p = q.tail.then(run, run);
  q.tail = p.catch(() => {});
  if (queues.size > 200) for (const [k, v] of queues) if (Date.now() - v.last > 600_000) queues.delete(k);
  return p;
}

/**
 * Client lié à une configuration (apiToken). `key` identifie la file d'appels (id d'instance).
 * - `call(method, path, { query, json })` → `{ result, info }` ou CfError(code)
 * - `list(path, query, max)` → tableau (pagination page/per_page, plafonné)
 * - `text(path, query)` → texte brut (export BIND)
 */
export function createClient(cfg, ctx, { key = 'default', timeoutMs = 15_000, signal } = {}) {
  const token = typeof cfg.apiToken === 'string' ? cfg.apiToken.trim() : '';
  if (!token || token === MASK) throw new CfError('AUTH');
  if (token.length > 512 || /[\s\u0000-\u001F]/.test(token)) throw new CfError('AUTH');

  const send = async (method, path, { query, json, body, headers, responseType } = {}) => {
    if (path.includes('..') || path.startsWith('/') || path.includes('//')) throw new CfError('invalid_request');
    try {
      return await ctx.connectors.rest.request({
        baseUrl: API_BASE, path, method, query, json, body, headers, timeoutMs, maxBytes: 8 * 1024 * 1024, responseType,
        auth: { type: 'bearer', token },
      });
    } catch (e) { throw new CfError(e.code ?? 'CONNECT'); } // code du connecteur, jamais le message brut
  };

  const call = (method, path, opts = {}) => enqueue(key, async () => {
    const res = await send(method, path, opts);
    const body = res.body;
    if (res.status >= 400 || (body && typeof body === 'object' && body.success === false)) throw new CfError(mapError(res.status, body), res.status);
    if (typeof body !== 'object' || body === null) throw new CfError('PROTOCOL', res.status);
    return { result: body.result, info: body.result_info ?? null, messages: body.messages ?? [] };
  }, signal);

  const list = async (path, query = {}, max = 500) => {
    const out = [];
    const perPage = Math.min(Math.max(Number(query.per_page) || 100, 5), 100);
    for (let page = 1; out.length < max && page <= 50; page++) {
      const { result, info } = await call('GET', path, { query: { ...query, page, per_page: perPage } });
      if (!Array.isArray(result)) throw new CfError('PROTOCOL');
      out.push(...result);
      if (!info || page >= (info.total_pages ?? 1) || result.length === 0) break;
    }
    return out.slice(0, max);
  };

  const text = (path, query) => enqueue(key, async () => {
    const res = await send('GET', path, { query, responseType: 'text' });
    if (res.status >= 400) throw new CfError(mapError(res.status, null), res.status);
    return String(res.body ?? '');
  }, signal);

  /** Envoi multipart (import BIND) : le corps est construit ici, sans dépendance. */
  const upload = (path, fields, file) => enqueue(key, async () => {
    const boundary = `----ologicos${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
    let body = '';
    for (const [k, v] of Object.entries(fields)) body += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
    body += `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="zone.txt"\r\nContent-Type: text/plain\r\n\r\n${file}\r\n--${boundary}--\r\n`;
    const res = await send('POST', path, { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } });
    if (res.status >= 400 || res.body?.success === false) throw new CfError(mapError(res.status, res.body), res.status);
    return { result: res.body?.result };
  }, signal);

  return { call, list, text, upload };
}

/** IP publique sortante via l'hôte Cloudflare (aucune donnée envoyée à un tiers). Retourne { ipv4, ipv6 } (null si indisponible). */
export async function lookupPublicIp(ctx, { ipv6 = false } = {}) {
  const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;
  const IPV6 = /^[0-9a-fA-F:]{3,45}$/;
  const fetchIp = async (url) => {
    try {
      const r = await ctx.connectors.rest.request({ url, method: 'GET', timeoutMs: 5000, maxBytes: 4096, responseType: 'text' });
      const m = /^ip=(.+)$/m.exec(String(r.body ?? ''));
      return m ? m[1].trim() : null;
    } catch { return null; }
  };
  const ip = await fetchIp(TRACE_URL);
  const v4 = ip && IPV4.test(ip) && ip.split('.').every((n) => Number(n) <= 255) ? ip : null;
  let v6 = ip && !v4 && IPV6.test(ip) ? ip : null;
  if (ipv6 && !v6) { const x = await fetchIp('https://[2606:4700:4700::1111]/cdn-cgi/trace'); v6 = x && IPV6.test(x) && x.includes(':') ? x : null; }
  return { ipv4: v4, ipv6: v6 };
}
