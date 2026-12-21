import { createHmac } from 'node:crypto';

/**
 * Client minimal de l'Auth API de Duo Security (signature v2, HMAC-SHA512). Aucune dépendance.
 * Les erreurs sont des codes génériques (`DUO_UNREACHABLE`, `DUO_AUTH`, `DUO_ERROR`) : ni skey ni corps brut ne fuient.
 */
export const DUO_HOST_RE = /^api-[a-z0-9]+\.(duosecurity|duofederal)\.com$/;
const TIMEOUT_MS = 8_000;
export const isValidDuoHost = (h) => typeof h === 'string' && DUO_HOST_RE.test(h);

const duoError = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });
/** Encodage Duo : urlencode strict (seul `~` reste non encodé). */
const enc = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const canon = (params) => Object.keys(params).sort().map((k) => `${enc(k)}=${enc(params[k])}`).join('&');
const rfc2822 = (d) => d.toUTCString().replace('GMT', '-0000');

/** En-têtes signés (exporté pour les tests : le calcul est déterministe pour une date donnée). */
export function signRequest({ method, host, path, params, ikey, skey, date = new Date() }) {
  const d = rfc2822(date);
  const sig = createHmac('sha512', skey).update([d, method.toUpperCase(), host.toLowerCase(), path, canon(params)].join('\n')).digest('hex');
  return { Date: d, Authorization: `Basic ${Buffer.from(`${ikey}:${sig}`).toString('base64')}` };
}

/**
 * @param {{ getConfig: () => ({ enabled?: boolean, apiHost: string, ikey: string, skey: string } | null), fetchImpl?: typeof fetch }} deps
 * `getConfig()` retourne la config déchiffrée (backend uniquement) ou null si Duo n'est pas configuré.
 */
export function createDuoClient({ getConfig, fetchImpl = fetch }) {
  async function call(method, path, params = {}, { ignoreEnabled = false, timeoutMs = TIMEOUT_MS } = {}) {
    const cfg = getConfig();
    if (!cfg || !cfg.apiHost || !cfg.ikey || !cfg.skey || (!ignoreEnabled && cfg.enabled === false)) throw duoError('DUO_NOT_CONFIGURED');
    if (!isValidDuoHost(cfg.apiHost)) throw duoError('DUO_NOT_CONFIGURED');
    const headers = signRequest({ method, host: cfg.apiHost, path, params, ikey: cfg.ikey, skey: cfg.skey });
    const qs = canon(params);
    const isGet = method === 'GET';
    let res;
    try {
      res = await fetchImpl(`https://${cfg.apiHost}${path}${isGet && qs ? `?${qs}` : ''}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: isGet ? headers : { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: isGet ? undefined : qs,
      });
    } catch { throw duoError('DUO_UNREACHABLE'); }
    let json = null;
    try { json = await res.json(); } catch { /* corps non JSON */ }
    if (res.status === 401 || res.status === 403 || json?.code === 40101 || json?.code === 40102 || json?.code === 40103) throw duoError('DUO_AUTH');
    if (!res.ok || json?.stat !== 'OK') throw duoError(res.status >= 500 ? 'DUO_UNREACHABLE' : 'DUO_ERROR');
    return json.response ?? {};
  }

  return {
    ping: () => call('GET', '/auth/v2/ping', {}, { ignoreEnabled: true }),
    /** Vérifie ikey/skey (appel signé). */
    check: () => call('GET', '/auth/v2/check', {}, { ignoreEnabled: true }),
    /** → { result: 'auth'|'allow'|'deny'|'enroll', devices?, statusMsg } */
    async preauth(username) {
      const r = await call('POST', '/auth/v2/preauth', { username });
      return { result: r.result, statusMsg: r.status_msg ?? '', devices: Array.isArray(r.devices) ? r.devices : [] };
    },
    /** Enrôlement : `username` = identifiant stable ; `alias` = e-mail (lisibilité console Duo uniquement). */
    async enroll(username, alias) {
      const r = await call('POST', '/auth/v2/enroll', { username, ...(alias ? { alias1: alias } : {}), valid_secs: 600 });
      return { activationUrl: r.activation_url, activationBarcode: r.activation_barcode, activationCode: r.activation_code, expiresAt: r.expiration };
    },
    /** → 'success' | 'waiting' | 'invalid' */
    async enrollStatus(username, activationCode) {
      const r = await call('POST', '/auth/v2/enroll_status', { user_id: username, activation_code: activationCode });
      return typeof r === 'string' ? r : (r.status ?? r);
    },
    /** Lance une notification push (asynchrone) ; retourne le `txid`. */
    async push(username, { ip } = {}) {
      const r = await call('POST', '/auth/v2/auth', { username, factor: 'push', device: 'auto', async: '1', ...(ip ? { ipaddr: ip } : {}), type: 'Connexion OlogicOS' });
      if (!r.txid) throw duoError('DUO_ERROR');
      return r.txid;
    },
    /** → 'pending' | 'allow' | 'deny' */
    async authStatus(txid) {
      const r = await call('GET', '/auth/v2/auth_status', { txid }, { timeoutMs: 30_000 });
      if (r.result === 'allow') return 'allow';
      if (r.result === 'deny') return 'deny';
      return 'pending';
    },
  };
}
