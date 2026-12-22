// Client qBittorrent WebUI API v2 : tout passe par ctx.connectors.rest. Session par cookie `SID` (login form-urlencoded),
// renouvelée de façon transparente sur HTTP 403 (un seul réessai). Le mot de passe et le SID ne sont jamais journalisés,
// jamais renvoyés ni inclus dans une erreur : seuls des codes sortent de ce fichier.
import { createHash, randomBytes } from 'node:crypto';

export class QbitError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

const SESSION_TTL_MS = 20 * 60_000;
const MAX_SESSIONS = 200;
const sessions = new Map(); // clé (cible+identifiants hachés) → { sid, expiresAt, pending }
const apiVersions = new Map(); // idem → { v, at }

/** `http(s)://hôte[:port][/préfixe]` sans identifiants, requête ni fragment. Retourne une base terminée par `/`. */
export function baseUrlOf(cfg) {
  const raw = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.trim() : '';
  let u;
  try { u = new URL(raw); } catch { throw new QbitError('invalid_target'); }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password || u.search || u.hash) throw new QbitError('invalid_target');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/`;
}

/** Corps `application/x-www-form-urlencoded` ; booléens → 'true'/'false', tableaux de hashes → `a|b`. */
export function formBody(fields) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    p.set(k, Array.isArray(v) ? v.join('|') : typeof v === 'boolean' ? String(v) : String(v));
  }
  return p.toString();
}

/** Corps `multipart/form-data` (champs texte + fichiers .torrent) → { body: Buffer, contentType }. */
export function multipartBody(fields, files) {
  const boundary = `----ologicos${randomBytes(12).toString('hex')}`;
  const chunks = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${Array.isArray(v) ? v.join('\n') : String(v)}\r\n`));
  }
  for (const f of files) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="torrents"; filename="${f.name}"\r\nContent-Type: application/x-bittorrent\r\n\r\n`), f.data, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

const sidFrom = (headers) => {
  const raw = headers?.['set-cookie'];
  for (const c of Array.isArray(raw) ? raw : raw ? [raw] : []) {
    const m = /^SID=([^;]*)/.exec(c);
    if (m) return m[1];
  }
  return null;
};

/** `2.11.2` → true si l'API ≥ 2.11 (qBittorrent ≥ 5 : stop/start remplacent pause/resume). */
export const usesStopStart = (webapi) => {
  const [maj, min] = String(webapi ?? '').split('.').map(Number);
  return maj > 2 || (maj === 2 && min >= 11);
};

/** Crée un client lié à une configuration d'instance (baseUrl, username, password, ignoreSslErrors). */
export function createClient(cfg, ctx, { timeoutMs = 10_000, signal } = {}) {
  const baseUrl = baseUrlOf(cfg);
  const origin = new URL(baseUrl).origin;
  const username = typeof cfg.username === 'string' ? cfg.username : '';
  const password = typeof cfg.password === 'string' ? cfg.password : '';
  if (!username || !password || password === '********') throw new QbitError('AUTH');
  const key = createHash('sha256').update(`${baseUrl}\n${username}\n${password}`).digest('hex');
  const insecure = cfg.ignoreSslErrors !== false;

  const raw = async (method, path, { query, body, headers = {}, maxBytes = 8 * 1024 * 1024, responseType, sid } = {}) => {
    if (signal?.aborted) throw new QbitError('TIMEOUT');
    try {
      return await ctx.connectors.rest.request({
        baseUrl, path: path.replace(/^\/+/, ''), method, query, body, timeoutMs, maxBytes, insecure, responseType,
        // Referer/Origin = la cible : la protection CSRF de qBittorrent les compare à l'en-tête Host.
        headers: { accept: 'application/json, text/plain;q=0.9', referer: baseUrl, origin, ...(sid ? { cookie: `SID=${sid}` } : {}), ...headers },
      });
    } catch (e) {
      throw new QbitError(e.code ?? 'CONNECT'); // code du connecteur, jamais le message brut
    }
  };

  const login = async () => {
    const res = await raw('POST', 'api/v2/auth/login', {
      body: formBody({ username, password }), headers: { 'content-type': 'application/x-www-form-urlencoded' }, responseType: 'text', maxBytes: 4096,
    });
    if (res.status === 403) throw new QbitError('BANNED', 403); // IP bannie après trop d'échecs
    // 204 sans contenu : accès déjà autorisé (liste blanche d'IP/sous-réseau, proxy d'authentification) ;
    // la première requête authentifiée suivante validera que la cible est bien un qBittorrent.
    if (res.status === 204) return sidFrom(res.headers) ?? '';
    if (res.status !== 200) throw new QbitError(`http_${res.status}`, res.status);
    if (String(res.body).trim() !== 'Ok.') throw new QbitError('AUTH', 401); // 200 « Fails. » = mauvais identifiants
    return sidFrom(res.headers) ?? ''; // pas de cookie : accès sans authentification (liste blanche locale)
  };

  const ensureSession = async (force) => {
    const cur = sessions.get(key);
    if (!force && cur?.sid !== undefined && cur.expiresAt > Date.now()) return cur.sid;
    if (cur?.pending) return cur.pending; // une seule connexion simultanée
    const pending = (async () => {
      try {
        const sid = await login();
        if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
        sessions.set(key, { sid, expiresAt: Date.now() + SESSION_TTL_MS });
        return sid;
      } catch (e) { sessions.delete(key); throw e; }
    })();
    sessions.set(key, { ...(force ? {} : cur ?? {}), pending, expiresAt: 0 });
    return pending;
  };

  const status = (res) => {
    if (res.status === 401) throw new QbitError('AUTH', 401);
    if (res.status === 403) throw new QbitError('AUTH', 403);
    if (res.status === 404) throw new QbitError('NOT_FOUND', 404);
    if (res.status === 409) throw new QbitError('CONFLICT', 409);
    if (res.status === 400 || res.status === 415) throw new QbitError('invalid_request', res.status);
    if (res.status >= 400) throw new QbitError(`http_${res.status}`, res.status);
    return res;
  };

  /** Appel authentifié ; sur 403 (session expirée) : nouvelle connexion puis UN réessai. */
  const call = async (method, path, opts = {}) => {
    let sid = await ensureSession(false);
    let res = await raw(method, path, { ...opts, sid });
    if (res.status === 403) {
      sid = await ensureSession(true);
      res = await raw(method, path, { ...opts, sid });
    }
    return status(res);
  };

  const get = (path, query, o = {}) => call('GET', path, { query, ...o });
  const form = (path, fields) => call('POST', path, { body: formBody(fields), headers: { 'content-type': 'application/x-www-form-urlencoded' }, responseType: 'text' });

  const webApiVersion = async () => {
    const c = apiVersions.get(key);
    if (c && Date.now() - c.at < 3_600_000) return c.v;
    const r = await get('api/v2/app/webapiVersion', undefined, { responseType: 'text', maxBytes: 64 });
    const v = String(r.body).trim().slice(0, 20);
    if (!/^\d+\.\d+(\.\d+)?$/.test(v)) throw new QbitError('PROTOCOL');
    apiVersions.set(key, { v, at: Date.now() });
    return v;
  };

  return {
    login: () => ensureSession(true),
    logout: async () => { const s = sessions.get(key); sessions.delete(key); if (s?.sid) await raw('POST', 'api/v2/auth/logout', { sid: s.sid, responseType: 'text' }).catch(() => undefined); },
    webApiVersion,
    version: async () => String((await get('api/v2/app/version', undefined, { responseType: 'text', maxBytes: 64 })).body).trim().slice(0, 40),
    maindata: async (rid) => {
      const { body } = await get('api/v2/sync/maindata', { rid }, { maxBytes: 64 * 1024 * 1024 });
      if (typeof body !== 'object' || body === null) throw new QbitError('PROTOCOL');
      return body;
    },
    json: async (path, query) => {
      const { body } = await get(path, query, { maxBytes: 16 * 1024 * 1024 });
      if (typeof body !== 'object' || body === null) throw new QbitError('PROTOCOL');
      return body;
    },
    text: async (path, query) => String((await get(path, query, { responseType: 'text', maxBytes: 4096 })).body).trim(),
    form,
    /** Ajout de torrents : multipart si des fichiers sont joints, sinon form-urlencoded. */
    add: async ({ urls, files, ...rest }) => {
      const fields = { ...rest, urls: urls.length ? urls.join('\n') : undefined };
      let r;
      if (!files.length) r = await form('api/v2/torrents/add', fields);
      else {
        const m = multipartBody(fields, files);
        r = await call('POST', 'api/v2/torrents/add', { body: m.body, headers: { 'content-type': m.contentType }, responseType: 'text' });
      }
      if (/^fails\./i.test(String(r.body).trim())) throw new QbitError('invalid_request', 200); // qBittorrent : « Fails. » = rien d'ajouté
    },
    stopStart: async () => usesStopStart(await webApiVersion()),
  };
}
