import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { mimeOf } from './mime.js';
import { parseBasic, parseBearer, verifyLink, sha256, signSession, verifySession, csrfToken, verifyCsrf, readCookie, signState, verifyState } from './auth.js';
import { randomBytes } from 'node:crypto';
import { inApi } from './data-config.js';
import { LOGIN_PATH, LOGOUT_PATH, SSO_PATH, SSO_CALLBACK_PATH, LOGIN_HEADERS, loginVars, renderLoginPage } from './login-templates.js';

/**
 * Gestionnaire HTTP d'un site (lecture seule). Dépendances injectées (`deps`) : `cfg()`, `source()` (handle de fichiers du nœud),
 * `dropSource()`, `stats`, `log(entry)`, `auth` ({ basic, token, linkSecret }), `lockout`, `limiter`.
 * Rien ici ne lit le disque ni le réseau directement : tout passe par le handle `ctx.storage` (droit `serve`, lecture seule).
 * Les erreurs de la source ne sortent jamais telles quelles : 404 / 502 génériques.
 */

const MAX_URL = 4096;
const COMPRESS_MIN = 1024;
const COMPRESS_MAX = 32 * 1024 * 1024;
const FORM_PREFIX = '_ologicos/';
const MAX_LOGIN_BODY = 4096;
const STATUS_TEXT = { 301: 'Moved Permanently', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 413: 'Payload Too Large', 416: 'Range Not Satisfiable', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable' };
const L10N = { fr: { index: 'Index de', up: 'Dossier parent', name: 'Nom', size: 'Taille', date: 'Modifié', empty: 'Dossier vide' }, en: { index: 'Index of', up: 'Parent directory', name: 'Name', size: 'Size', date: 'Modified', empty: 'Empty directory' } };

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

/** Chemin d'URL → segments décodés une seule fois. `null` = requête rejetée (400). */
export function decodePath(pathname) {
  const segs = [];
  for (const raw of pathname.split('/')) {
    if (!raw) continue;
    let s;
    try { s = decodeURIComponent(raw); } catch { return null; }
    if (s === '.' || s === '..' || /[/\\\x00-\x1f\x7f]/.test(s) || Buffer.byteLength(s) > 255) return null; // eslint-disable-line no-control-regex
    segs.push(s);
  }
  return segs;
}

export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return /^bytes=.*,/.test(header) ? null : 'invalid'; // plusieurs plages : réponse complète
  let start; let end;
  if (m[1] === '') { const n = Number(m[2]); if (n === 0) return 'invalid'; start = Math.max(0, size - n); end = size - 1; } else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  return start >= size || start > end ? 'invalid' : { start, end };
}

const acceptsEncoding = (header, enc) => new RegExp(`(^|[\\s,])${enc}\\s*(;\\s*q=(?!0(\\.0*)?(,|$)))?`, 'i').test(String(header ?? ''));
const notFoundCode = new Set(['NOT_FOUND', 'NOT_DIR', 'IS_DIR', 'INVALID_INPUT']);

/** `next` du formulaire : chemin local uniquement (jamais d'URL absolue, de `//hôte` ni de retour vers les routes réservées). */
export function safeNext(v) {
  const s = typeof v === 'string' ? v : '';
  if (!s.startsWith('/') || s.startsWith('//') || s.length > 1024 || /[\\\x00-\x1f\x7f]/.test(s) || s.startsWith(`/${FORM_PREFIX}`)) return '/'; // eslint-disable-line no-control-regex
  return s;
}

/** Lit un corps borné ; `null` si la limite est dépassée (le flux est vidé, jamais détruit : la réponse reste possible). */
export function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let n = 0; let over = false; const chunks = [];
    req.on('data', (d) => { n += d.length; if (n > max) { over = true; return; } chunks.push(d); });
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Compte du portail admis sur ce site : identifiant listé ou rôle listé (un compte suspendu n'est jamais retourné par le cœur). */
export const ssoAllowed = (cfg, who) => !!who && (cfg.ssoUserIds.includes(String(who.id)) || cfg.ssoRoles.includes(who.role) || cfg.ssoGroups.some((g) => (who.groupIds ?? []).includes(g)));

export function createSiteHandler(deps) {
  const { stats, log } = deps;

  async function statOrNull(h, path) {
    try { return await h.stat(path); } catch (e) { if (notFoundCode.has(e?.code)) return null; throw e; }
  }

  async function handle(req, res, info) {
    const started = performance.now();
    const cfg = deps.cfg();
    const rec = { status: 0, bytes: 0, secure: info.secure, tls: info.secure ? req.socket.getProtocol?.() ?? null : null, path: '', ip: info.clientIp, user: null, file: null };
    stats.start();
    let recorded = false;
    const record = () => {
      if (recorded) return; recorded = true; stats.end();
      rec.status = rec.status || res.statusCode; rec.ms = performance.now() - started;
      stats.record(rec);
      log?.({ ts: new Date(), ip: rec.ip, method: req.method, path: rec.path, status: rec.status, bytes: rec.bytes, ms: Math.round(rec.ms), user: rec.user, host: info.host, secure: info.secure });
    };
    res.once('close', record);

    const base = () => {
      const h = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' };
      if (info.secure && cfg.hstsSeconds) h['strict-transport-security'] = `max-age=${cfg.hstsSeconds}`;
      for (const [k, v] of cfg.headers) h[k.toLowerCase()] = v;
      const origin = req.headers.origin;
      if (cfg.corsOrigins.length && typeof origin === 'string') {
        if (cfg.corsOrigins.includes('*')) h['access-control-allow-origin'] = '*';
        else if (cfg.corsOrigins.includes(origin)) { h['access-control-allow-origin'] = origin; h.vary = 'Origin'; }
      }
      return h;
    };
    const lang = /^fr/i.test(String(req.headers['accept-language'] ?? '')) ? 'fr' : 'en';
    const send = (status, body, headers = {}) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '');
      rec.status = status; rec.bytes += req.method === 'HEAD' ? 0 : buf.length;
      res.writeHead(status, { ...base(), 'content-type': 'text/plain; charset=utf-8', 'content-length': buf.length, ...headers });
      res.end(req.method === 'HEAD' ? undefined : buf);
    };
    const fail = (status, headers = {}) => { rec.denied = status === 403 || status === 429; send(status, STATUS_TEXT[status] ?? 'Error', headers); };

    try {
      if (!req.url || req.url.length > MAX_URL) return fail(400);
      const rawPath = req.url.split('?')[0];
      const formPost = req.method === 'POST' && cfg.authForm && (rawPath === LOGIN_PATH || rawPath === LOGOUT_PATH); // seules routes acceptant POST
      const apiRaw = cfg.apiEnabled && (rawPath === cfg.apiPrefix || rawPath.startsWith(`${cfg.apiPrefix}/`)); // routes d'API : seules autres routes acceptant POST/PUT/PATCH/DELETE
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !formPost && !(apiRaw && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method))) return fail(405, { allow: 'GET, HEAD, OPTIONS' });

      // 1. HTTP → HTTPS
      if (!info.secure && cfg.redirectHttps && cfg.httpsPort) {
        const host = String(info.host ?? '').replace(/[^A-Za-z0-9.:\-[\]]/g, '');
        const port = cfg.httpsPort === 443 ? '' : `:${cfg.httpsPort}`;
        rec.path = '(redirect)';
        return send(301, '', { location: `https://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}${port}${req.url}`, 'content-length': 0 });
      }
      // 2. Filtrage réseau + débit
      if (cfg.allow.any && !cfg.allow.test(info.clientIp)) return fail(403);
      if (cfg.deny.any && cfg.deny.test(info.clientIp)) return fail(403);
      if (!deps.limiter.hit(info.clientIp, cfg.rateLimitPerMin)) return fail(429, { 'retry-after': '60' });

      let url;
      try { url = new URL(req.url, 'http://x'); } catch { return fail(400); }
      const segs = decodePath(url.pathname);
      if (!segs) return fail(400);
      const rel = segs.join('/');
      const trailingSlash = url.pathname.endsWith('/');
      rec.path = `/${rel}${trailingSlash && rel ? '/' : ''}`.slice(0, 512);

      if (req.method === 'OPTIONS') {
        const m = inApi(cfg, rel) ? 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS' : 'GET, HEAD, OPTIONS';
        return send(204, '', { allow: m, 'access-control-allow-methods': m, 'access-control-allow-headers': 'Authorization, Range, Content-Type, X-Requested-With', 'access-control-max-age': '600', 'content-length': 0 });
      }

      // 2b. Routes réservées du mode formulaire (avant l'authentification ; jamais servies depuis la source)
      if (cfg.authForm && `${rel}/`.startsWith(FORM_PREFIX)) return await formRoute(req, res, url, rel, cfg, info, send, lang, rec, fail);

      let via = null;
      // 3. Authentification (les globs publics et les liens signés valides en sont exemptés)
      const apiPath = inApi(cfg, rel);
      const isPublic = !apiPath && (!cfg.authRequired || cfg.publicRe.some((re) => re.test(rel))); // l'API n'est jamais publique
      if (!isPublic) {
        const a = await authorize(req, url, rel, cfg, info);
        if (a.blocked) return fail(429, { 'retry-after': String(a.blocked) });
        if (!a.ok) { rec.authFail = !!a.attempted; return unauthorized(cfg, send, req, url, a); }
        rec.user = a.user ?? null; via = a.via ?? null;
      }
      if (apiPath) {
        if (!deps.api || !cfg.authRequired) return fail(404);
        rec.file = null;
        return await deps.api.handle({ cfg, req, url, segs: segs.slice(cfg.apiPrefix.split('/').filter(Boolean).length), user: rec.user, via, ip: info.clientIp, send, lang, title: info.host || 'API' });
      }

      // 4. Règles de chemin (dotfiles, motifs interdits)
      if (!cfg.serveDotfiles && segs.some((s) => s.startsWith('.') && s !== '.well-known')) return fail(404);
      if (cfg.denyRe.some((re) => re.test(rel))) return fail(404);

      // 5. Résolution dans la source
      let h;
      try { h = await deps.source(); } catch (e) { return fail(e?.code === 'NOT_FOUND' || e?.code === 'NOT_CONFIGURED' ? 503 : 502); }
      let target;
      try { target = await resolveTarget(h, cfg, rel, trailingSlash, req); } catch (e) { if (!notFoundCode.has(e?.code)) deps.dropSource(); return fail(502); }

      if (target.redirect) { const q = url.search ?? ''; return send(301, '', { location: `${encPath(`/${rel}`)}/${q}`, 'content-length': 0 }); }
      if (target.listing) return await listing(h, cfg, rel, target.dir, send, lang, req);
      if (!target.file) return await notFound(h, cfg, send, req, rec);
      return await serveFile(h, cfg, target.file, target.st, { rel: target.rel ?? rel, req, res, rec, send, base, info, status: 200, url, segs });
    } catch (e) {
      if (e?.code && !notFoundCode.has(e.code)) deps.dropSource();
      if (!res.headersSent) fail(502); else res.destroy();
    }
  }

  async function resolveTarget(h, cfg, rel, trailingSlash, req) {
    const full = [cfg.rootPath, rel].filter(Boolean).join('/');
    const st = await statOrNull(h, full);
    if (st?.type === 'dir') {
      if (!trailingSlash && rel) return { redirect: true };
      for (const idx of cfg.indexFiles) {
        const p = [full, idx].filter(Boolean).join('/');
        const s = await statOrNull(h, p);
        if (s?.type === 'file') return { file: p, st: s, rel: [rel, idx].filter(Boolean).join('/') };
      }
      if (cfg.defaultPage) {
        const p = [cfg.rootPath, cfg.defaultPage].filter(Boolean).join('/');
        const s = await statOrNull(h, p);
        if (s?.type === 'file') return { file: p, st: s, rel: cfg.defaultPage };
      }
      if (cfg.directoryListing) return { listing: true, dir: full }; // `full` vaut '' à la racine : ne jamais le tester comme booléen
      return {};
    }
    if (st?.type === 'file') return { file: full, st };
    if (cfg.spaFallback && req.method !== 'OPTIONS' && /text\/html|\*\/\*/.test(String(req.headers.accept ?? '')) && !/\.[A-Za-z0-9]{1,8}$/.test(rel)) {
      for (const idx of [...cfg.indexFiles, cfg.defaultPage].filter(Boolean)) {
        const p = [cfg.rootPath, idx].filter(Boolean).join('/');
        const s = await statOrNull(h, p);
        if (s?.type === 'file') return { file: p, st: s, rel: idx };
      }
    }
    return {};
  }

  async function authorize(req, url, rel, cfg, info) {
    const ip = info.clientIp;
    // lien signé
    const sig = url.searchParams.get('_olsig');
    if (sig && deps.auth.linkSecret && verifyLink(await deps.auth.linkSecret(), `/${rel}`, sig)) return { ok: true, user: 'link', via: 'link' };
    if (cfg.authForm) {
      const user = verifySession(await deps.auth.linkSecret(), readCookie(req.headers.cookie, info.secure ? '__Host-olws' : 'olws'));
      if (user && (!deps.auth.active || await deps.auth.active(user))) return { ok: true, user, via: 'session' };
    }
    const authz = req.headers.authorization;
    if (cfg.authToken) {
      const tok = parseBearer(authz);
      if (tok) {
        const key = `${ip}|token`; const b = deps.lockout.blockedFor(key); if (b) return { blocked: b };
        const name = await deps.auth.token(sha256(tok));
        if (name) { deps.lockout.ok(key); return { ok: true, user: name, via: 'token' }; }
        deps.lockout.fail(key); return { ok: false, attempted: true };
      }
    }
    if (cfg.authBasic) {
      const b = parseBasic(authz);
      if (b) {
        const key = `${ip}|${b.user.toLowerCase()}`; const blocked = deps.lockout.blockedFor(key); if (blocked) return { blocked };
        const name = await deps.auth.basic(b.user, b.password);
        if (name) { deps.lockout.ok(key); return { ok: true, user: name, via: 'basic' }; }
        deps.lockout.fail(key); return { ok: false, attempted: true };
      }
    }
    return { ok: false };
  }

  function unauthorized(cfg, send, req, url, a) {
    const headers = { 'cache-control': 'no-store' };
    if (cfg.authForm && !a.attempted && ['GET', 'HEAD'].includes(req.method) && /text\/html/.test(String(req.headers.accept ?? ''))) {
      const next = safeNext(`${url.pathname}${url.search}`);
      return send(303, '', { ...headers, location: `${LOGIN_PATH}${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`, 'content-length': 0 });
    }
    if (cfg.authForm) { if (cfg.authToken) headers['www-authenticate'] = `Bearer realm="${cfg.authRealm}"`; } else if (cfg.authBasic) headers['www-authenticate'] = `Basic realm="${cfg.authRealm}", charset="UTF-8"`;
    else if (cfg.authToken) headers['www-authenticate'] = `Bearer realm="${cfg.authRealm}"`;
    return send(401, STATUS_TEXT[401], headers);
  }

  /** `GET|POST /_ologicos/login`, `POST /_ologicos/logout` ; tout autre chemin réservé : 404. */
  async function formRoute(req, res, url, rel, cfg, info, send, lang, rec, fail) {
    const secure = info.secure;
    const cookieName = secure ? '__Host-olws' : 'olws';
    const flags = `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
    const secret = await deps.auth.linkSecret();
    const page = (status, error, next, extra = {}) => send(status, renderLoginPage(cfg, loginVars({ cfg, lang, next, csrf: csrfToken(secret, info.clientIp), error })), { ...LOGIN_HEADERS, ...extra });
    const path = `/${rel}`;

    if (path === LOGOUT_PATH && req.method === 'POST') {
      return send(303, '', { 'set-cookie': `${cookieName}=; ${flags}; Max-Age=0`, location: LOGIN_PATH, 'cache-control': 'no-store', 'content-length': 0 });
    }
    if (path === SSO_PATH || path === SSO_CALLBACK_PATH) {
      if (!cfg.authSso || !deps.sso || !['GET', 'HEAD'].includes(req.method)) return fail(404);
      return path === SSO_PATH ? ssoStart(req, url, cfg, info, send, secret, flags) : ssoCallback(req, url, cfg, info, send, secret, flags, page, rec, cookieName);
    }
    if (path !== LOGIN_PATH) return fail(404);
    const next = safeNext(url.searchParams.get('next'));
    if (req.method === 'GET' || req.method === 'HEAD') {
      const user = verifySession(secret, readCookie(req.headers.cookie, cookieName));
      if (user && (!deps.auth.active || await deps.auth.active(user))) { rec.user = user; return send(303, '', { location: next, 'cache-control': 'no-store', 'content-length': 0 }); }
      return page(200, '', next);
    }
    if (req.method !== 'POST') return fail(405, { allow: 'GET, HEAD, POST' });
    if (!cfg.loginLocal) return fail(404); // identification par le portail seulement : pas de formulaire local
    if (!/^application\/x-www-form-urlencoded\b/i.test(String(req.headers['content-type'] ?? ''))) return fail(415);
    const raw = await readBody(req, MAX_LOGIN_BODY);
    if (raw === null) return fail(413);
    const form = new URLSearchParams(raw);
    const fnext = safeNext(form.get('next'));
    const user = String(form.get('username') ?? ''); const password = String(form.get('password') ?? '');
    if (!verifyCsrf(secret, info.clientIp, form.get('csrf'))) return page(403, 'CSRF', fnext);
    if (!user || user.length > 128 || password.length > 512) return page(401, 'AUTH', fnext);
    const key = `${info.clientIp}|${user.toLowerCase()}`;
    const blocked = deps.lockout.blockedFor(key);
    if (blocked) { rec.denied = true; return page(429, 'BLOCKED', fnext, { 'retry-after': String(blocked) }); }
    const name = await deps.auth.basic(user, password);
    if (!name) { deps.lockout.fail(key); rec.authFail = true; return page(401, 'AUTH', fnext); }
    deps.lockout.ok(key);
    rec.user = name;
    const ttl = cfg.sessionHours * 3600;
    const value = signSession(secret, name, Math.floor(Date.now() / 1000) + ttl);
    return send(303, '', { 'set-cookie': `${cookieName}=${value}; ${flags}; Max-Age=${ttl}`, location: fnext, 'cache-control': 'no-store', 'content-length': 0 });
  }

  /** Hôte demandé = l'un des FQDN du site (ou, pour un site par défaut sans FQDN, l'hôte reçu) : base de l'URL de retour. */
  function originOf(cfg, info, req) {
    const bare = String(info.host ?? '').toLowerCase();
    if (!/^[a-z0-9.\-]{1,253}$|^[0-9a-f:]{2,45}$/.test(bare)) return null;
    const ok = cfg.hosts.some((h) => h === bare || (h.startsWith('*.') && bare.endsWith(h.slice(1)) && bare.length > h.length - 1)) || (cfg.isDefault && !cfg.hosts.length);
    if (!ok) return null;
    // `info.host` est sans port : on le reprend de l'en-tête Host (le cœur le retire pour la correspondance des sites).
    const m = /:(\d{1,5})$/.exec(String(req?.headers?.host ?? '').trim());
    const port = m && Number(m[1]) >= 1 && Number(m[1]) <= 65535 ? `:${Number(m[1])}` : '';
    const name = bare.includes(':') ? `[${bare}]` : bare;
    return `${info.secure ? 'https' : 'http'}://${name}${port}`;
  }

  /** `GET /_ologicos/sso` : mémorise la demande (état signé + nonce lié au navigateur) puis renvoie vers le portail. */
  async function ssoStart(req, url, cfg, info, send, secret) {
    const origin = originOf(cfg, info, req);
    if (!origin) return send(404, STATUS_TEXT[404]);
    const nonce = randomBytes(16).toString('base64url');
    const state = signState(secret, { i: deps.instanceId, o: origin, n: nonce, x: safeNext(url.searchParams.get('next')), e: Math.floor(Date.now() / 1000) + 600 });
    const target = `${cfg.ssoPortalUrl}/sso?${new URLSearchParams({ moduleId: 'web-server', instanceId: deps.instanceId, state })}`;
    return send(303, '', { location: target, 'cache-control': 'no-store', 'content-length': 0, 'set-cookie': `olws-sso=${nonce}; Path=${SSO_PATH}; HttpOnly; SameSite=Lax; Max-Age=600${info.secure ? '; Secure' : ''}` });
  }

  /** `GET /_ologicos/sso/callback?code&state` : échange du ticket, contrôle d'accès du site, ouverture de session. */
  async function ssoCallback(req, url, cfg, info, send, secret, flags, page, rec, cookieName) {
    const key = `${info.clientIp}|sso`;
    const blocked = deps.lockout.blockedFor(key);
    if (blocked) { rec.denied = true; return page(429, 'BLOCKED', '/', { 'retry-after': String(blocked) }); }
    const state = String(url.searchParams.get('state') ?? ''); const st = verifyState(secret, state);
    const nonce = readCookie(req.headers.cookie, 'olws-sso');
    const clear = `olws-sso=; Path=${SSO_PATH}; HttpOnly; SameSite=Lax; Max-Age=0${info.secure ? '; Secure' : ''}`;
    if (!st || st.i !== deps.instanceId || !nonce || nonce !== st.n) { deps.lockout.fail(key); rec.authFail = true; return page(401, 'SSO_FAILED', '/', { 'set-cookie': clear }); }
    let who = null;
    try { who = await deps.sso.redeem({ code: url.searchParams.get('code'), instanceId: deps.instanceId, state }); } catch { who = null; }
    if (!who) { deps.lockout.fail(key); rec.authFail = true; return page(401, 'SSO_FAILED', '/', { 'set-cookie': clear }); }
    if (!ssoAllowed(cfg, who)) { rec.denied = true; rec.authFail = true; return page(403, 'SSO_DENIED', '/', { 'set-cookie': clear }); }
    deps.lockout.ok(key);
    rec.user = `portal:${who.id}`;
    const ttl = cfg.sessionHours * 3600;
    const value = signSession(secret, `portal:${who.id}`, Math.floor(Date.now() / 1000) + ttl);
    return send(303, '', { 'set-cookie': [`${cookieName}=${value}; ${flags}; Max-Age=${ttl}`, clear], location: safeNext(st.x), 'cache-control': 'no-store', 'content-length': 0 });
  }

  async function notFound(h, cfg, send, req, rec) {
    if (cfg.errorPage404) {
      const p = [cfg.rootPath, cfg.errorPage404].filter(Boolean).join('/');
      const st = await statOrNull(h, p).catch(() => null);
      if (st?.type === 'file' && st.size !== null && st.size <= 1024 * 1024) {
        const { stream } = await h.read(p);
        const chunks = []; for await (const c of stream) chunks.push(c);
        return send(404, Buffer.concat(chunks), { 'content-type': mimeOf(cfg.errorPage404).type });
      }
    }
    rec.status = 404;
    return send(404, STATUS_TEXT[404]);
  }

  async function listing(h, cfg, rel, full, send, lang, req) {
    const L = L10N[lang];
    const entries = (await h.listAll(full)).filter((e) => e.type !== 'link' && (cfg.serveDotfiles || !e.name.startsWith('.')) && !cfg.denyRe.some((re) => re.test([rel, e.name].filter(Boolean).join('/')))).slice(0, 5000);
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    const fmt = (n) => (n === null || n === undefined ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MiB` : `${(n / 1073741824).toFixed(2)} GiB`);
    const root = rel ? `/${encPath(rel)}/` : '/';
    const rows = entries.map((e) => `<tr><td><a href="${root}${encodeURIComponent(e.name)}${e.type === 'dir' ? '/' : ''}">${esc(e.name)}${e.type === 'dir' ? '/' : ''}</a></td><td>${fmt(e.size)}</td><td>${e.modifiedAt ? esc(new Date(e.modifiedAt).toISOString().slice(0, 19).replace('T', ' ')) : ''}</td></tr>`).join('');
    const up = rel ? `<p><a href="${rel.includes('/') ? `/${encPath(rel.slice(0, rel.lastIndexOf('/')))}/` : '/'}">${L.up}</a></p>` : '';
    const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${L.index} /${esc(rel)}</title><style>body{font-family:system-ui,sans-serif;margin:2rem;color-scheme:light dark}table{border-collapse:collapse;min-width:min(40rem,100%)}td,th{padding:.3rem .8rem;text-align:left}a{text-decoration:none}</style></head><body><h1>${L.index} /${esc(rel)}</h1>${up}<table><thead><tr><th>${L.name}</th><th>${L.size}</th><th>${L.date}</th></tr></thead><tbody>${rows || `<tr><td colspan="3">${L.empty}</td></tr>`}</tbody></table></body></html>`;
    return send(200, html, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
  }

  async function serveFile(h, cfg, full, st, { rel, req, res, rec, send, base, info, status, url, segs }) {
    const size = st.size ?? 0;
    const mtime = st.modifiedAt ? new Date(st.modifiedAt) : null;
    if (cfg.maxResponseMb && size > cfg.maxResponseMb * 1048576) { rec.denied = true; return send(413, STATUS_TEXT[413]); }
    const name = full.slice(full.lastIndexOf('/') + 1);
    const { type, compressible } = mimeOf(name);
    rec.file = `/${rel}`.slice(0, 512);
    if (url && deps.render && cfg.tplEnabled && type.startsWith('text/html') && ['GET', 'HEAD'].includes(req.method) && size <= cfg.tplMaxBytes && (!cfg.tplRe.length || cfg.tplRe.some((re) => re.test(rel)))) {
      return await servePage(h, cfg, full, { rel, req, res, rec, send, base, url, segs, status, type, compressible });
    }
    const etag = `W/"${size.toString(16)}-${mtime ? mtime.getTime().toString(16) : '0'}"`;
    const rule = cfg.cache.find(([re]) => re.test(rel));
    const maxAge = rule ? rule[1] : cfg.defaultCacheSeconds;
    const priv = cfg.authRequired && !cfg.publicRe.some((re) => re.test(rel));
    const headers = {
      ...base(), 'content-type': type, 'accept-ranges': 'bytes', etag,
      'cache-control': `${priv ? 'private' : 'public'}, ${maxAge > 0 ? `max-age=${maxAge}` : 'no-cache'}`,
    };
    if (mtime) headers['last-modified'] = mtime.toUTCString();
    if (cfg.downloadRe.some((re) => re.test(rel))) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;

    // Requêtes conditionnelles
    const inm = req.headers['if-none-match'];
    const ims = req.headers['if-modified-since'] && Date.parse(req.headers['if-modified-since']);
    if ((inm && inm.split(',').map((s) => s.trim().replace(/-(br|gzip)"$/, '"')).some((t) => t === etag || t === '*')) || (!inm && ims && mtime && Math.floor(mtime.getTime() / 1000) * 1000 <= ims)) {
      rec.notModified = true; rec.status = 304;
      const { 'content-type': _t, ...h304 } = headers; // eslint-disable-line no-unused-vars
      res.writeHead(304, h304); return res.end();
    }

    // Plage
    let range = parseRange(req.headers.range, size);
    const ifRange = req.headers['if-range'];
    if (range && ifRange && ifRange !== etag && (!mtime || Date.parse(ifRange) !== Math.floor(mtime.getTime() / 1000) * 1000)) range = null;
    if (range === 'invalid') { rec.denied = false; return send(416, STATUS_TEXT[416], { 'content-range': `bytes */${size}` }); }

    // Compression à la volée (fichier entier, texte, taille raisonnable)
    let enc = null;
    if (!range && cfg.compression && compressible && size >= COMPRESS_MIN && size <= COMPRESS_MAX) {
      enc = acceptsEncoding(req.headers['accept-encoding'], 'br') ? 'br' : acceptsEncoding(req.headers['accept-encoding'], 'gzip') ? 'gzip' : null;
    }
    if (compressible) headers.vary = headers.vary ? `${headers.vary}, Accept-Encoding` : 'Accept-Encoding';

    if (range) { rec.range = true; status = 206; headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`; headers['content-length'] = range.end - range.start + 1; } else if (!enc) headers['content-length'] = size;
    if (enc) { headers['content-encoding'] = enc; headers.etag = etag.replace(/"$/, `-${enc}"`); }

    if (req.method === 'HEAD') { rec.status = status; res.writeHead(status, headers); return res.end(); }

    const { stream } = await h.read(full, range ? { range } : {});
    rec.status = status;
    res.writeHead(status, headers);
    const meter = new Transform({ transform(chunk, _e, cb) { rec.bytes += chunk.length; cb(null, chunk); } });
    const parts = [stream];
    if (enc === 'br') parts.push(zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size } }));
    else if (enc === 'gzip') parts.push(zlib.createGzip({ level: 6 }));
    parts.push(meter, res);
    const abort = () => stream.destroy();
    res.once('close', abort);
    try { await pipeline(parts); } catch { if (!res.writableEnded) res.destroy(); } finally { res.off('close', abort); }
  }

  /** Page HTML avec balises remplacées : lue entièrement (≤ tplMaxBytes), jamais d'ETag/304/Range (le contenu dépend de la requête et de la base). */
  async function servePage(h, cfg, full, { rel, req, res, rec, send, base, url, segs, status, type, compressible }) {
    const { stream } = await h.read(full, {});
    const chunks = []; let n = 0;
    for await (const c of stream) { n += c.length; if (n > cfg.tplMaxBytes) { stream.destroy(); return send(413, STATUS_TEXT[413]); } chunks.push(c); }
    const out = await deps.render(Buffer.concat(chunks).toString('utf8'), { query: url.searchParams, segs, user: rec.user });
    let body = Buffer.from(out.html, 'utf8');
    const rule = cfg.cache.find(([re]) => re.test(rel));
    const maxAge = rule ? rule[1] : cfg.defaultCacheSeconds;
    const priv = cfg.authRequired && !cfg.publicRe.some((re) => re.test(rel));
    const headers = { ...base(), 'content-type': type, 'cache-control': out.count ? 'private, no-store' : `${priv ? 'private' : 'public'}, ${maxAge > 0 ? `max-age=${maxAge}` : 'no-cache'}` };
    if (compressible) headers.vary = headers.vary ? `${headers.vary}, Accept-Encoding` : 'Accept-Encoding';
    if (cfg.compression && body.length >= COMPRESS_MIN) {
      const enc = acceptsEncoding(req.headers['accept-encoding'], 'br') ? 'br' : acceptsEncoding(req.headers['accept-encoding'], 'gzip') ? 'gzip' : null;
      if (enc) { body = await new Promise((ok, ko) => (enc === 'br' ? zlib.brotliCompress : zlib.gzip)(body, (e, b) => (e ? ko(e) : ok(b)))); headers['content-encoding'] = enc; }
    }
    if (out.count) rec.data = out.count; // statistiques : page avec données
    rec.status = status; rec.bytes += req.method === 'HEAD' ? 0 : body.length;
    headers['content-length'] = body.length;
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  return handle;
}
