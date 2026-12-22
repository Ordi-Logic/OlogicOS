import net from 'node:net';
import { TEMPLATE_IDS, validateCustomHtml } from './login-templates.js';
import { readDataConfig } from './data-config.js';

/** Configuration d'un site : lecture tolérante de `instance.config` (champs plats du manifeste) → objet validé. Aucune E/S. */

const CSV = (v) => String(v ?? '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
const LINES = (v) => String(v ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
const bool = (v, d = false) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true');
const int = (v, d, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : d; };

export const FORBIDDEN_HEADERS = new Set(['content-length', 'transfer-encoding', 'connection', 'host', 'set-cookie', 'content-encoding', 'content-range', 'upgrade']);
export const SOURCE_RE = /^[a-z][a-z0-9-]{0,60}:[A-Za-z0-9_-]{1,64}$/;
const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;

/** Motif « glob » (`*` un segment, `**` plusieurs, `?` un caractère) → RegExp ancrée. */
export function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') { if (glob[i + 1] === '*') { out += '.*'; i++; } else out += '[^/]*'; } else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** CIDR/IP simple → test d'appartenance via BlockList (IPv4 et IPv6). */
export function ipMatcher(list) {
  const bl = new net.BlockList(); let any = false;
  for (const e of list) {
    const [addr, bits] = e.split('/');
    const fam = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
    if (!fam) continue;
    try { if (bits === undefined) bl.addAddress(addr, fam); else bl.addSubnet(addr, Number(bits), fam); any = true; } catch { /* ignoré */ }
  }
  return { any, test: (ip) => { try { return bl.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4'); } catch { return false; } } };
}

export function validIpEntry(e) {
  const [addr, bits] = String(e).split('/');
  if (net.isIPv4(addr)) return bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= 32);
  if (net.isIPv6(addr)) return bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= 128);
  return false;
}

/** Chemin de source relatif (sous-dossier racine, page par défaut) : jamais de `..`, jamais absolu. */
export function cleanRel(p) {
  const parts = String(p ?? '').replaceAll('\\', '/').split('/').filter((s) => s && s !== '.');
  if (parts.some((s) => s === '..' || /[\x00-\x1f\x7f]/.test(s))) return null; // eslint-disable-line no-control-regex
  return parts.join('/');
}

/**
 * @returns {{ cfg: object, errors: string[] }} `errors` = codes génériques (HOSTS, PORTS, SOURCE, ROOT_PATH, INDEX, HEADERS, IP, CACHE…).
 */
export function readConfig(config = {}) {
  const errors = [];
  const cfg = {
    hosts: CSV(config.hosts).map((h) => h.toLowerCase()),
    isDefault: bool(config.isDefault),
    httpPort: config.httpPort ? int(config.httpPort, NaN, 1, 65535) : null,
    httpsPort: config.httpsPort ? int(config.httpsPort, NaN, 1, 65535) : null,
    bindAddress: String(config.bindAddress ?? '').trim() || '0.0.0.0',
    trustedProxies: CSV(config.trustedProxies),
    redirectHttps: bool(config.redirectHttps),
    hstsSeconds: int(config.hstsSeconds, 0, 0, 63072000),
    tlsSource: config.tlsSource === 'selfsigned' ? 'selfsigned' : 'vault',
    certificatePem: typeof config.certificatePem === 'string' ? config.certificatePem : '',
    privateKeyPem: typeof config.privateKeyPem === 'string' ? config.privateKeyPem : '',
    passphrase: typeof config.passphrase === 'string' ? config.passphrase : '',
    source: String(config.source ?? '').trim(),
    rootPath: cleanRel(config.rootPath),
    indexFiles: CSV(config.indexFiles ?? 'index.html,index.htm'),
    defaultPage: config.defaultPage ? cleanRel(config.defaultPage) : '',
    directoryListing: bool(config.directoryListing),
    spaFallback: bool(config.spaFallback),
    errorPage404: config.errorPage404 ? cleanRel(config.errorPage404) : '',
    errorPage403: config.errorPage403 ? cleanRel(config.errorPage403) : '',
    serveDotfiles: bool(config.serveDotfiles),
    denyGlobs: LINES(config.denyGlobs),
    compression: bool(config.compression, true),
    defaultCacheSeconds: int(config.defaultCacheSeconds, 0, 0, 31536000),
    cacheRules: LINES(config.cacheRules),
    customHeaders: LINES(config.customHeaders),
    corsOrigins: CSV(config.corsOrigins),
    downloadGlobs: LINES(config.downloadGlobs),
    authBasic: bool(config.authBasic),
    authToken: bool(config.authToken),
    authRealm: String(config.authRealm ?? 'Restricted').replace(/["\\\r\n]/g, '').slice(0, 80) || 'Restricted',
    authSso: bool(config.authSso),
    ssoPortalUrl: String(config.ssoPortalUrl ?? '').trim().replace(/\/+$/, ''),
    ssoUserIds: CSV(config.ssoUserIds),
    ssoGroups: CSV(config.ssoGroups),
    ssoRoles: CSV(config.ssoRoles).filter((r) => ['admin', 'operator', 'viewer'].includes(r)),
    authMode: config.authMode === 'form' ? 'form' : 'basic',
    loginTemplate: TEMPLATE_IDS.includes(config.loginTemplate) ? config.loginTemplate : 'minimal',
    loginTitle: String(config.loginTitle ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 80), // eslint-disable-line no-control-regex
    loginMessage: String(config.loginMessage ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 200), // eslint-disable-line no-control-regex
    loginCustomHtml: typeof config.loginCustomHtml === 'string' ? config.loginCustomHtml : '',
    sessionHours: int(config.sessionHours, 12, 1, 720),
    publicGlobs: LINES(config.publicGlobs),
    ipAllow: CSV(config.ipAllow),
    ipDeny: CSV(config.ipDeny),
    rateLimitPerMin: int(config.rateLimitPerMin, 0, 0, 100000),
    maxResponseMb: int(config.maxResponseMb, 0, 0, 1048576),
  };
  if (!cfg.hosts.length && !cfg.isDefault) cfg.isDefault = true; // sans FQDN : site par défaut du port
  if (cfg.hosts.some((h) => h.length > 253 || /\s/.test(h))) errors.push('HOSTS');
  if (Number.isNaN(cfg.httpPort) || Number.isNaN(cfg.httpsPort) || (cfg.httpPort === null && cfg.httpsPort === null)) errors.push('PORTS');
  if (!net.isIP(cfg.bindAddress)) errors.push('BIND_ADDRESS');
  if (!SOURCE_RE.test(cfg.source)) errors.push('SOURCE');
  if (cfg.rootPath === null) { errors.push('ROOT_PATH'); cfg.rootPath = ''; }
  if (cfg.defaultPage === null) { errors.push('DEFAULT_PAGE'); cfg.defaultPage = ''; }
  if (cfg.errorPage404 === null) cfg.errorPage404 = '';
  if (cfg.errorPage403 === null) cfg.errorPage403 = '';
  if (cfg.indexFiles.some((f) => f.includes('/') || f.includes('\\') || f === '..' || f.length > 255)) errors.push('INDEX');
  if ([...cfg.ipAllow, ...cfg.ipDeny, ...cfg.trustedProxies].some((e) => !validIpEntry(e))) errors.push('IP');
  // en-têtes personnalisés « Nom: valeur »
  cfg.headers = [];
  for (const l of cfg.customHeaders) {
    const i = l.indexOf(':');
    const name = i > 0 ? l.slice(0, i).trim() : '';
    const value = i > 0 ? l.slice(i + 1).trim() : '';
    if (!HEADER_NAME.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase()) || /[\r\n\x00]/.test(value) || value.length > 1000) { errors.push('HEADERS'); continue; } // eslint-disable-line no-control-regex
    cfg.headers.push([name, value]);
  }
  // règles de cache « glob: secondes »
  cfg.cache = [];
  for (const l of cfg.cacheRules) {
    const i = l.lastIndexOf(':');
    const secs = i > 0 ? Number(l.slice(i + 1).trim()) : NaN;
    if (!Number.isInteger(secs) || secs < 0 || secs > 31536000) { errors.push('CACHE'); continue; }
    cfg.cache.push([globToRegExp(l.slice(0, i).trim()), secs]);
  }
  cfg.denyRe = cfg.denyGlobs.map(globToRegExp);
  cfg.publicRe = cfg.publicGlobs.map(globToRegExp);
  cfg.downloadRe = cfg.downloadGlobs.map(globToRegExp);
  cfg.allow = ipMatcher(cfg.ipAllow);
  cfg.deny = ipMatcher(cfg.ipDeny);
  cfg.authRequired = cfg.authBasic || cfg.authToken || cfg.authSso;
  cfg.authForm = (cfg.authBasic && cfg.authMode === 'form') || cfg.authSso; // l'identification par le portail passe toujours par la page de connexion
  cfg.loginLocal = cfg.authBasic; // formulaire identifiant / mot de passe affiché
  if (cfg.authSso) {
    let u = null; try { u = new URL(cfg.ssoPortalUrl); } catch { /* invalide */ }
    if (!u || !['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) errors.push('SSO_PORTAL_URL'); else cfg.ssoPortalUrl = u.origin + u.pathname.replace(/\/+$/, '');
    if (!cfg.ssoUserIds.length && !cfg.ssoRoles.length && !cfg.ssoGroups.length) errors.push('SSO_NO_ACCESS');
  }
  if (config.loginTemplate && !TEMPLATE_IDS.includes(config.loginTemplate)) errors.push('LOGIN_TEMPLATE');
  const loginErr = validateCustomHtml(cfg.loginCustomHtml, { local: cfg.loginLocal, sso: cfg.authSso });
  if (loginErr) { errors.push(loginErr); cfg.loginCustomHtml = ''; }
  const dc = readDataConfig(config, { authRequired: cfg.authRequired });
  Object.assign(cfg, dc.data); errors.push(...dc.errors);
  if (cfg.httpsPort && cfg.tlsSource === 'vault' && !(cfg.certificatePem && cfg.privateKeyPem)) errors.push('CERT_MISSING');
  return { cfg, errors: [...new Set(errors)] };
}

/** Empreinte de ce qui change le comportement réseau d'un site (hôtes, ports, TLS) : un changement de contenu ne rebinde pas. */
export function networkSignature(cfg, certStamp = '') {
  return JSON.stringify([cfg.hosts, cfg.isDefault, cfg.httpPort, cfg.httpsPort, cfg.bindAddress, cfg.trustedProxies, cfg.tlsSource, certStamp, cfg.tlsSource === 'vault' ? [cfg.certificatePem.length, cfg.certificatePem.slice(-64), cfg.privateKeyPem.length] : null]);
}
