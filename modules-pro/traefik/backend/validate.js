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

/** Configuration d'instance normalisée (secrets compris : usage backend seul). */
export function normConfig(c = {}) {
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
  return { mode, hostRef, version, httpPort, httpsPort, apiPort, apiPassword, apiHost, baseDomain, acme, autoExpose: c.autoExpose !== false, insecureUpstream: c.insecureUpstream === true };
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
