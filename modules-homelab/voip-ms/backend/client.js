// Client de l'API REST VoIP.ms : tout passe par ctx.connectors.rest. Les identifiants proviennent de la config de l'instance
// (déjà déchiffrée par ctx.getInstance). VoIP.ms n'accepte QUE le GET (un POST renvoie HTTP 500 / faute SOAP) : les
// identifiants voyagent donc en query ; le connecteur ne journalise jamais les URL et les erreurs ne portent que des codes.
// VoIP.ms répond HTTP 200 même en cas d'erreur : le vrai résultat est le champ JSON `status` ("success" ou un code).
export class VoipError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

export const API_URL = 'https://voip.ms/api/v1/rest.php';
const MASK = '********';

/** Statuts « aucun résultat » : ce sont des listes vides, pas des erreurs. */
const EMPTY = new Set(['no_sms', 'no_cdr', 'no_did', 'no_dids', 'no_account', 'no_voicemail', 'no_voicemails', 'no_messages', 'no_forwarding', 'no_mailbox']);
const AUTH = new Set(['invalid_credentials', 'invalid_login', 'invalid_username', 'invalid_password']);
const API_OFF = new Set(['api_disabled', 'api_not_enabled', 'api_not_enable']);

/** Traduit le `status` JSON de VoIP.ms en code d'erreur borné (jamais de texte distant brut). */
export function mapStatus(status) {
  const s = String(status ?? '').toLowerCase();
  if (AUTH.has(s)) return 'AUTH';
  if (s === 'ip_not_enabled') return 'ip_not_enabled';
  if (API_OFF.has(s)) return 'api_disabled';
  if (/^(missing|invalid)_/.test(s)) return 'invalid_request';
  return /^[a-z0-9_]{1,60}$/.test(s) ? `api_${s}` : 'api_error';
}

// Espacement minimal entre deux appels d'une même instance (limites de débit de l'API) : file sérielle.
let GAP_MS = 500;
export const setThrottle = (ms) => { GAP_MS = ms; };
const queues = new Map(); // clé → { tail: Promise, last: number }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function enqueue(key, fn, signal) {
  const q = queues.get(key) ?? { tail: Promise.resolve(), last: 0 };
  queues.set(key, q);
  const run = async () => {
    if (signal?.aborted) throw new VoipError('TIMEOUT');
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
 * Client lié à une configuration (apiUsername, apiPassword). `key` identifie la file d'appels (id d'instance).
 * `call(method, params)` → objet JSON `success` (ou `{ status, empty: true }` pour un « aucun résultat »), sinon VoipError(code).
 */
export function createClient(cfg, ctx, { key = 'default', timeoutMs = 15_000, signal } = {}) {
  const username = typeof cfg.apiUsername === 'string' ? cfg.apiUsername.trim() : '';
  const password = typeof cfg.apiPassword === 'string' ? cfg.apiPassword : '';
  if (!username || !password || password === MASK) throw new VoipError('AUTH');
  if (username.length > 254 || password.length > 512) throw new VoipError('invalid_request');

  const send = async (method, params) => {
    const q = { api_username: username, api_password: password, method, content_type: 'json' };
    for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== null && v !== '') q[k] = typeof v === 'boolean' ? (v ? 1 : 0) : v;
    try {
      return await ctx.connectors.rest.request({ url: API_URL, method: 'GET', query: q, timeoutMs, maxBytes: 8 * 1024 * 1024, responseType: 'text' });
    } catch (e) {
      throw new VoipError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
  };

  const call = (method, params = {}) => enqueue(key, async () => {
    const res = await send(method, params);
    if (res.status >= 400) throw new VoipError(`http_${res.status}`, res.status);
    let body;
    try { body = JSON.parse(String(res.body ?? '')); } catch { throw new VoipError('PROTOCOL'); }
    if (typeof body !== 'object' || body === null) throw new VoipError('PROTOCOL');
    if (body.status === 'success') return body;
    if (EMPTY.has(String(body.status))) return { status: body.status, empty: true };
    throw new VoipError(mapStatus(body.status));
  }, signal);

  return { call };
}

/** IP publique sortante (uniquement à l'échec `ip_not_enabled`) : aucune donnée utilisateur n'est envoyée. */
export async function lookupPublicIp(ctx) {
  try {
    const r = await ctx.connectors.rest.request({ url: 'https://api.ipify.org?format=json', method: 'GET', timeoutMs: 4000, maxBytes: 4096 });
    const ip = r.body?.ip;
    return typeof ip === 'string' && /^[0-9a-fA-F:.]{3,45}$/.test(ip) ? ip : null;
  } catch { return null; }
}
