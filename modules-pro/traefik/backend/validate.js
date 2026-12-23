// Validation stricte de toutes les entrées qui finissent dans la configuration Traefik ou dans une commande distante.
import { createHash } from 'node:crypto';

export class TraefikError extends Error {
  constructor(code, field = null) { super(field ? `${code}: ${field}` : code); this.code = code; this.field = field; }
}
const bad = (field) => new TraefikError('invalid_input', field);

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV6_RE = /^[0-9a-f:]{2,39}$/i;
const NAME_RE = /^[a-z][a-z0-9-]{0,50}$/;
const PATH_RE = /^\/[A-Za-z0-9._~/-]{0,200}$/;
const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const VERSION_RE = /^3\.\d{1,3}\.\d{1,3}$/;

export const AUTO_PREFIX = 'ol-';
/** Fournisseurs DNS-01 à jeton unique : nom Traefik → variable d'environnement. */
export const DNS_PROVIDERS = Object.freeze({ cloudflare: 'CF_DNS_API_TOKEN', digitalocean: 'DO_AUTH_TOKEN', hetzner: 'HETZNER_API_KEY', gandiv5: 'GANDIV5_PERSONAL_ACCESS_TOKEN', duckdns: 'DUCKDNS_TOKEN' });
export const CHALLENGES = ['none', 'http', 'tls', 'dns'];
export const MIDDLEWARE_TYPES = ['basicAuth', 'redirectHttps', 'ipAllowList', 'rateLimit', 'stripPrefix', 'securityHeaders'];

export const isHost = (h) => typeof h === 'string' && (HOST_RE.test(h) || (h.includes(':') && IPV6_RE.test(h)));
const port = (v, field, def) => {
  const n = v === undefined || v === '' || v === null ? def : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw bad(field);
  return n;
};
const name = (v, field = 'name') => {
  if (typeof v !== 'string' || !NAME_RE.test(v) || v.startsWith(AUTO_PREFIX)) throw bad(field);
  return v;
};

/** Domaines supplémentaires (liste séparée par des virgules, 10 max) : l'exposition choisit parmi `baseDomain` + ceux-ci. */
function extraDomains(c, baseDomain) {
  const raw = Array.isArray(c.extraDomains) ? c.extraDomains : String(c.extraDomains ?? '').split(/[\s,;]+/);
  const out = [...new Set(raw.map((d) => String(d).trim().toLowerCase()).filter(Boolean))].filter((d) => d !== baseDomain);
  if (out.length > 10 || !out.every((d) => HOST_RE.test(d))) throw bad('extraDomains');
  return out;
}

export const PUBLISH_VIA = ['none', 'docker', 'ssh'];
const HOSTREF_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ENTRY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const DIR_RE = /^\/[A-Za-z0-9._/-]{1,200}$/;

const apiUrl = (v) => {
  let u;
  try { u = new URL(String(v ?? '').trim()); } catch { throw bad('apiUrl'); }
  const path = u.pathname.replace(/\/+$/, '');
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash || !isHost(u.hostname.replace(/^\[|\]$/g, '')) || (path && !PATH_RE.test(path))) throw bad('apiUrl');
  return `${u.protocol}//${u.host}${path}`;
};
const optional = (v, def, re, field) => {
  const s = String(v ?? def).trim();
  if (s && !re.test(s)) throw bad(field);
  return s;
};

/** Traefik déjà installé : API à surveiller et, en option, dossier du « file provider » où publier. */
function normExternal(c) {
  const publishVia = c.publishVia || 'none';
  if (!PUBLISH_VIA.includes(publishVia)) throw bad('publishVia');
  const apiUser = String(c.apiUser ?? '').trim();
  if (!/^[^:\x00-\x1f]{0,128}$/.test(apiUser)) throw bad('apiUser');
  const apiPassword = String(c.apiPassword ?? '');
  if (apiPassword.length > 256 || (apiUser && !apiPassword)) throw bad('apiPassword');
  const out = { mode: 'external', publishVia, hostRef: '', containerName: '', dynamicDir: '', apiUrl: apiUrl(c.apiUrl), apiUser, apiPassword, insecureApi: c.insecureApi === true };
  if (publishVia !== 'none') {
    out.hostRef = String(c.hostRef ?? '').trim();
    if (!HOSTREF_RE.test(out.hostRef)) throw bad('hostRef');
    out.dynamicDir = String(c.dynamicDir ?? '').trim().replace(/(?<=.)\/+$/, '');
    if (!DIR_RE.test(out.dynamicDir) || out.dynamicDir.split('/').includes('..')) throw bad('dynamicDir');
  }
  if (publishVia === 'docker') {
    out.containerName = String(c.containerName ?? '').trim();
    if (!CONTAINER_RE.test(out.containerName)) throw bad('containerName');
  }
  const httpsEntryPoint = optional(c.httpsEntryPoint, 'websecure', ENTRY_RE, 'httpsEntryPoint') || 'websecure';
  const baseDomain = String(c.baseDomain ?? '').trim().toLowerCase();
  if (baseDomain && !HOST_RE.test(baseDomain)) throw bad('baseDomain');
  return {
    ...out, extraDomains: extraDomains(c, baseDomain), httpEntryPoint: optional(c.httpEntryPoint, 'web', ENTRY_RE, 'httpEntryPoint'), httpsEntryPoint,
    certResolver: optional(c.certResolver, '', ENTRY_RE, 'certResolver'), httpsPort: port(c.httpsPort, 'httpsPort', 443),
    baseDomain, acme: { challenge: 'none' }, autoExpose: c.autoExpose !== false, insecureUpstream: c.insecureUpstream === true,
  };
}

/** Configuration d'instance normalisée (secrets compris : usage backend seul). */
export function normConfig(c = {}) {
  if (c.mode === 'external') return normExternal(c);
  const mode = c.mode === 'native' ? 'native' : 'docker';
  const hostRef = String(c.hostRef ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(hostRef)) throw bad('hostRef');
  const version = String(c.version || '3.5.0').replace(/^v/, '');
  if (!VERSION_RE.test(version)) throw bad('version');
  const httpPort = port(c.httpPort, 'httpPort', 80);
  const httpsPort = port(c.httpsPort, 'httpsPort', 443);
  const apiPort = port(c.apiPort, 'apiPort', 8099);
  if (new Set([httpPort, httpsPort, apiPort]).size !== 3) throw bad('apiPort');
  const apiPassword = String(c.apiPassword ?? '');
  if (apiPassword.length < 12 || apiPassword.length > 128) throw bad('apiPassword');
  const baseDomain = String(c.baseDomain ?? '').trim().toLowerCase();
  if (baseDomain && !HOST_RE.test(baseDomain)) throw bad('baseDomain');
  const extra = extraDomains(c, baseDomain);
  const apiHost = String(c.apiHost ?? '').trim();
  if (apiHost && !isHost(apiHost)) throw bad('apiHost');
  const challenge = CHALLENGES.includes(c.acmeChallenge) ? c.acmeChallenge : 'none';
  const acme = { challenge };
  if (challenge !== 'none') {
    acme.email = String(c.acmeEmail ?? '').trim();
    if (!EMAIL_RE.test(acme.email)) throw bad('acmeEmail');
  }
  if (challenge === 'dns') {
    if (!Object.hasOwn(DNS_PROVIDERS, c.dnsProvider)) throw bad('dnsProvider');
    acme.provider = c.dnsProvider;
    acme.token = String(c.dnsToken ?? '');
    if (!/^[\x21-\x7e]{8,512}$/.test(acme.token)) throw bad('dnsToken');
  }
  return { mode, hostRef, version, httpPort, httpsPort, apiPort, apiPassword, apiHost, baseDomain, extraDomains: extra, acme, autoExpose: c.autoExpose !== false, insecureUpstream: c.insecureUpstream === true };
}

/** `{SHA}…` : format htpasswd accepté par Traefik. Réservé aux mots de passe longs (API générée) ou saisis pour basicAuth. */
export const htpasswdSha = (user, password) => `${user}:{SHA}${createHash('sha1').update(password).digest('base64')}`;

const list = (v, field, max, check) => {
  if (!Array.isArray(v) || !v.length || v.length > max || !v.every(check)) throw bad(field);
  return [...new Set(v)];
};

const CIDR_RE = /^((\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?|[0-9a-f:]{2,39}(\/\d{1,3})?)$/i;
const int = (v, field, min, max) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw bad(field); return n; };

const MIDDLEWARE_SPECS = {
  basicAuth: (o, prev) => {
    const username = String(o.username ?? '');
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(username)) throw bad('username');
    if (!o.password && prev?.username === username) return prev;
    const password = String(o.password ?? '');
    if (password.length < 12 || password.length > 128) throw bad('password');
    return { username, hash: htpasswdSha(username, password) };
  },
  redirectHttps: () => ({}),
  ipAllowList: (o) => ({ sourceRange: list(o.sourceRange, 'sourceRange', 30, (x) => typeof x === 'string' && CIDR_RE.test(x)) }),
  rateLimit: (o) => ({ average: int(o.average, 'average', 1, 100000), burst: int(o.burst ?? o.average, 'burst', 1, 100000) }),
  stripPrefix: (o) => ({ prefixes: list(o.prefixes, 'prefixes', 10, (x) => typeof x === 'string' && PATH_RE.test(x)) }),
  securityHeaders: () => ({}),
};

/** Objet manuel (routeur, service, middleware) validé et réduit aux seules clés connues. `prev` : version enregistrée. */
export function normObject(kind, input = {}, prev = null) {
  if (kind === 'router') {
    const spec = {
      hosts: list(input.hosts?.map?.((h) => String(h).toLowerCase()), 'hosts', 5, (h) => HOST_RE.test(h)),
      service: name(input.service, 'service'),
      tls: input.tls !== false,
      middlewares: input.middlewares?.length ? list(input.middlewares, 'middlewares', 10, (m) => NAME_RE.test(m)) : [],
    };
    if (input.pathPrefix) { if (!PATH_RE.test(input.pathPrefix)) throw bad('pathPrefix'); spec.pathPrefix = input.pathPrefix; }
    return { kind, name: name(input.name), spec };
  }
  if (kind === 'service') {
    const urls = list(input.urls, 'urls', 10, (u) => {
      try { const x = new URL(u); return ['http:', 'https:'].includes(x.protocol) && !x.username && !x.password && isHost(x.hostname.replace(/^\[|\]$/g, '')) && !x.search && !x.hash; } catch { return false; }
    });
    return { kind, name: name(input.name), spec: { urls: urls.map((u) => new URL(u).href), passHostHeader: input.passHostHeader !== false } };
  }
  if (kind === 'middleware') {
    if (!MIDDLEWARE_TYPES.includes(input.type)) throw bad('type');
    return { kind, name: name(input.name), spec: { type: input.type, options: MIDDLEWARE_SPECS[input.type](input.options ?? {}, prev?.spec?.options) } };
  }
  throw bad('kind');
}

/** Ce qui peut être renvoyé au navigateur : jamais de hash. */
export const publicObject = (o) => (o.spec.type === 'basicAuth'
  ? { kind: o.kind, name: o.name, spec: { type: 'basicAuth', options: { username: o.spec.options.username } } }
  : { kind: o.kind, name: o.name, spec: o.spec });
