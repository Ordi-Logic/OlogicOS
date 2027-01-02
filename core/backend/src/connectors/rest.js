import { createHash } from 'node:crypto';
import { Agent, request as undiciRequest } from 'undici';
import { ConnectorError, redact } from './errors.js';

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);

/**
 * Client REST générique : certificats auto-signés / CA privée / certificat client (mTLS) par appel, jetons mis en cache
 * (avec renouvellement automatique sur 401), taille et durée bornées, pas de redirection suivie.
 * C'est ce client — appelé côté serveur depuis les routes/jobs d'un module — qui remplace un proxy
 * navigateur : il n'existe volontairement aucun proxy HTTP générique exposé aux utilisateurs.
 */
export function createRestConnector({ defaultTimeoutMs: initialTimeoutMs = 15_000, defaultMaxBytes = 5 * 1024 * 1024 } = {}) {
  let defaultTimeoutMs = initialTimeoutMs; // modifiable à chaud (paramètres système)
  const agents = new Map();
  const tokens = new Map(); // cacheKey → { token, expiresAt, pending }

  const digest = (v) => (v ? createHash('sha256').update(v).digest('hex') : '');

  function agentFor({ insecure = false, ca, cert, key: clientKey } = {}) {
    // Le certificat client fait partie de la clé : deux identités ne partagent jamais une connexion.
    const key = `${insecure ? 1 : 0}:${digest(ca)}:${digest(cert)}:${digest(clientKey)}`;
    let a = agents.get(key);
    if (!a) {
      // Pool keep-alive par origine (sessions TLS réutilisées) : jusqu'à 50 sockets, inactifs conservés 30 s.
      a = new Agent({ connect: { rejectUnauthorized: !insecure, ...(ca ? { ca } : {}), ...(cert && clientKey ? { cert, key: clientKey } : {}) }, connections: 50, pipelining: 1, keepAliveTimeout: 30_000, keepAliveMaxTimeout: 60_000 });
      agents.set(key, a);
    }
    return a;
  }

  function buildUrl({ url, baseUrl, path, query }) {
    let u;
    try {
      if (url) u = new URL(url);
      else {
        if (!baseUrl) throw new Error('url ou baseUrl requis');
        const base = new URL(baseUrl);
        u = new URL(path ?? '', base.href.endsWith('/') ? base.href : `${base.href}/`);
        // Un `path` de type "//autre-hôte" ou "http://autre" ne doit jamais changer d'hôte.
        if (u.origin !== base.origin) throw new Error('path hors de baseUrl');
      }
    } catch (e) {
      throw new ConnectorError('INVALID_TARGET', `URL invalide : ${e.message}`);
    }
    if (!['http:', 'https:'].includes(u.protocol)) throw new ConnectorError('INVALID_TARGET', 'protocole http(s) requis');
    if (u.username || u.password) throw new ConnectorError('INVALID_TARGET', 'identifiants dans l\'URL interdits (utiliser auth)');
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    return u;
  }

  async function resolveToken(provider, force) {
    const { key, fetch: fetchToken, ttlMs = 300_000 } = provider;
    const cur = tokens.get(key);
    if (!force && cur?.token && cur.expiresAt > Date.now()) return cur.token;
    if (cur?.pending) return cur.pending; // une seule récupération simultanée
    const pending = (async () => {
      try {
        const r = await fetchToken();
        const token = typeof r === 'string' ? r : r?.token;
        if (!token) throw new ConnectorError('AUTH', 'le fournisseur de jeton n\'a rien retourné');
        const ttl = typeof r === 'object' && r.expiresInMs ? r.expiresInMs : ttlMs;
        tokens.set(key, { token, expiresAt: Date.now() + ttl });
        return token;
      } catch (e) {
        tokens.delete(key);
        throw e;
      }
    })();
    tokens.set(key, { ...(cur ?? {}), pending });
    return pending;
  }

  async function authHeaders(auth, forceToken) {
    if (!auth) return {};
    switch (auth.type) {
      case 'bearer': return { authorization: `Bearer ${auth.token}` };
      case 'basic': return { authorization: `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}` };
      case 'header': return { [auth.name.toLowerCase()]: auth.value };
      case 'token': {
        const t = await resolveToken(auth.provider, forceToken);
        return { [(auth.header ?? 'authorization').toLowerCase()]: `${auth.scheme ?? 'Bearer'} ${t}`.trim() };
      }
      default: throw new ConnectorError('INVALID_TARGET', `auth.type inconnu : ${auth.type}`);
    }
  }

  function mapError(e, timeoutMs) {
    if (e instanceof ConnectorError) return e;
    const code = e.code ?? e.cause?.code ?? '';
    if (e.name === 'TimeoutError' || e.name === 'AbortError' || /TIMEOUT/.test(code)) return new ConnectorError('TIMEOUT', `délai dépassé (${timeoutMs} ms)`, { cause: e });
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(code)) return new ConnectorError('TLS', `certificat refusé (${code})`, { cause: e });
    return new ConnectorError('CONNECT', redact(`connexion impossible (${code || e.message})`), { cause: e });
  }

  async function once(opts, forceToken) {
    const method = (opts.method ?? 'GET').toUpperCase();
    if (!METHODS.has(method)) throw new ConnectorError('INVALID_TARGET', `méthode non supportée : ${method}`);
    const url = buildUrl(opts);
    const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
    const maxBytes = opts.maxBytes ?? defaultMaxBytes;
    const headers = { accept: 'application/json, text/plain;q=0.9, */*;q=0.5', ...Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])) };
    Object.assign(headers, await authHeaders(opts.auth, forceToken));
    let body = opts.body;
    if (opts.json !== undefined) { body = JSON.stringify(opts.json); headers['content-type'] ??= 'application/json'; }

    const started = Date.now();
    let res;
    try {
      res = await undiciRequest(url, {
        method, headers, body, dispatcher: agentFor(opts), signal: opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        headersTimeout: timeoutMs, bodyTimeout: timeoutMs,
      });
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > maxBytes) { res.body.destroy(); throw new ConnectorError('TOO_LARGE', `réponse > ${maxBytes} octets`); }
        chunks.push(chunk);
      }
      const buf = Buffer.concat(chunks);
      const ctype = String(res.headers['content-type'] ?? '');
      const rt = opts.responseType ?? 'auto';
      let parsed;
      if (rt === 'buffer') parsed = buf;
      else if (rt === 'text' || (rt === 'auto' && !/json/i.test(ctype))) parsed = buf.toString('utf8');
      else {
        try { parsed = buf.length ? JSON.parse(buf.toString('utf8')) : null; }
        catch (e) { throw new ConnectorError('PROTOCOL', 'JSON invalide dans la réponse', { cause: e }); }
      }
      return { status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, headers: res.headers, body: parsed, ms: Date.now() - started };
    } catch (e) {
      if (opts.signal?.aborted && !(e instanceof ConnectorError)) throw new ConnectorError('TIMEOUT', 'requête annulée par l\'appelant', { cause: e });
      throw mapError(e, timeoutMs);
    }
  }

  async function request(opts) {
    let r = await once(opts, false);
    if (r.status === 401 && opts.auth?.type === 'token') r = await once(opts, true); // jeton périmé : un seul réessai
    if (opts.throwOnHttpError && !r.ok) {
      throw Object.assign(new ConnectorError('PROTOCOL', `HTTP ${r.status}`), { response: r });
    }
    return r;
  }

  /**
   * Réponse en flux, découpée en lignes (NDJSON, SSE…) : `{ status, ok, headers, lines }` où `lines` est un
   * AsyncIterable<string>. `timeoutMs` = délai d'inactivité (en-têtes puis entre deux morceaux), `maxBytes` = total,
   * `signal` annule. Une réponse non 2xx n'est pas une exception : `lines` est vide et `errorBody` (≤ 4 Kio) la décrit.
   * Le parsing du protocole reste dans l'appelant.
   */
  async function stream(opts) {
    const method = (opts.method ?? 'GET').toUpperCase();
    if (!METHODS.has(method)) throw new ConnectorError('INVALID_TARGET', `méthode non supportée : ${method}`);
    const url = buildUrl(opts);
    const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
    const maxBytes = opts.maxBytes ?? defaultMaxBytes;
    const headers = { accept: 'text/event-stream, application/x-ndjson, application/json;q=0.5', ...Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])) };
    Object.assign(headers, await authHeaders(opts.auth, false));
    let body = opts.body;
    if (opts.json !== undefined) { body = JSON.stringify(opts.json); headers['content-type'] ??= 'application/json'; }

    let res;
    try {
      res = await undiciRequest(url, {
        method, headers, body, dispatcher: agentFor(opts), signal: opts.signal,
        headersTimeout: timeoutMs, bodyTimeout: timeoutMs,
      });
    } catch (e) {
      throw mapError(e, timeoutMs);
    }
    const ok = res.statusCode >= 200 && res.statusCode < 300;
    const base = { status: res.statusCode, ok, headers: res.headers };
    if (!ok) {
      let errorBody = '';
      try {
        for await (const chunk of res.body) { errorBody += chunk.toString('utf8'); if (errorBody.length >= 4096) { res.body.destroy(); break; } }
      } catch { /* corps d'erreur illisible : le statut suffit */ }
      return { ...base, errorBody: errorBody.slice(0, 4096), lines: (async function* () {})() };
    }
    async function* lines() {
      const decoder = new TextDecoder('utf-8');
      let size = 0; let buf = '';
      try {
        for await (const chunk of res.body) {
          size += chunk.length;
          if (size > maxBytes) { res.body.destroy(); throw new ConnectorError('TOO_LARGE', `flux > ${maxBytes} octets`); }
          buf += decoder.decode(chunk, { stream: true });
          let i;
          while ((i = buf.search(/\r\n|\n|\r/)) !== -1) {
            const line = buf.slice(0, i);
            buf = buf.slice(buf[i] === '\r' && buf[i + 1] === '\n' ? i + 2 : i + 1);
            yield line;
          }
          if (buf.length > 1024 * 1024) throw new ConnectorError('TOO_LARGE', 'ligne > 1 Mio');
        }
        buf += decoder.decode();
        if (buf) yield buf;
      } catch (e) {
        throw mapError(e, timeoutMs);
      }
    }
    return { ...base, lines: lines() };
  }

  return {
    request,
    stream,
    get: (url, o = {}) => request({ ...o, ...(typeof url === 'string' ? { url } : url), method: 'GET' }),
    invalidateToken: (key) => tokens.delete(key),
    /** Délai par défaut des requêtes sans `timeoutMs` explicite (réglage système, appliqué à chaud). */
    setDefaultTimeout(ms) { if (Number.isFinite(ms) && ms > 0) defaultTimeoutMs = ms; },
    /** Diagnostic du pool : agents (un par politique TLS) et connexions par origine. Aucune URL complète. */
    stats() {
      let origins = 0; let connected = 0; let free = 0; let pending = 0; let running = 0;
      for (const a of agents.values()) {
        for (const o of Object.values(a.stats ?? {})) { origins++; connected += o.connected ?? 0; free += o.free ?? 0; pending += o.pending ?? 0; running += o.running ?? 0; }
      }
      return { agents: agents.size, origins, connected, free, pending, running };
    },
    async close() { for (const a of agents.values()) await a.close(); agents.clear(); tokens.clear(); },
  };
}
