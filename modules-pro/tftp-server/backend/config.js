import net from 'node:net';

/** Configuration d'un serveur TFTP : lecture tolérante de `instance.config` → objet validé. Aucune E/S. */

const CSV = (v) => String(v ?? '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
const bool = (v, d = false) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true');
const int = (v, d, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : d; };

export const SOURCE_RE = /^[a-z][a-z0-9-]{0,60}:[A-Za-z0-9_-]{1,64}$/;
const HOST_RE = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

export function ipMatcher(list) {
  const bl = new net.BlockList(); let any = false;
  for (const e of list) {
    const [addr, bits] = e.split('/');
    const fam = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
    if (!fam) continue;
    try { if (bits === undefined) bl.addAddress(addr, fam); else bl.addSubnet(addr, Number(bits), fam); any = true; } catch { /* entrée ignorée */ }
  }
  return { any, test: (ip) => { try { return bl.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4'); } catch { return false; } } };
}
const validIp = (e) => { const [a, b] = String(e).split('/'); return (net.isIPv4(a) && (b === undefined || (/^\d+$/.test(b) && +b <= 32))) || (net.isIPv6(a) && (b === undefined || (/^\d+$/.test(b) && +b <= 128))); };

/** Chemin relatif dans une source : jamais de `..`, jamais absolu, jamais de caractère de contrôle. `null` si invalide. */
export function cleanRel(p) {
  const parts = String(p ?? '').replaceAll('\\', '/').split('/').filter((s) => s && s !== '.');
  // eslint-disable-next-line no-control-regex
  if (parts.some((s) => s === '..' || /[\x00-\x1f\x7f]/.test(s))) return null;
  return parts.join('/');
}

/** URL http(s) de base (modèles iPXE/GRUB) : sans identifiants, sans fragment ; sans `/` final. `null` si invalide. */
export function cleanHttpBase(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.hash || u.search) return null;
    return u.href.replace(/\/+$/, '');
  } catch { return null; }
}

/** @returns {{ cfg: object, errors: string[] }} `errors` = codes génériques. */
export function readConfig(config = {}) {
  const errors = [];
  const source = String(config.source ?? '').trim();
  const rootPath = cleanRel(config.rootPath);
  const httpBase = cleanHttpBase(config.httpBaseUrl);
  const cfg = {
    port: int(config.port ?? 69, NaN, 1, 65535),
    bindAddress: String(config.bindAddress ?? '').trim() || '0.0.0.0',
    source,
    rootPath: rootPath ?? '',
    readOnly: bool(config.readOnly, true),
    maxBlksize: int(config.maxBlksize, 1468, 512, 65464),
    maxWindowsize: int(config.maxWindowsize, 1, 1, 64),
    timeoutSec: int(config.timeoutSec, 3, 1, 60),
    retries: int(config.retries, 5, 1, 10),
    maxSessions: int(config.maxSessions, 32, 1, 256),
    maxPerIp: int(config.maxPerIp, 4, 0, 256),
    maxFileMb: int(config.maxFileMb, 512, 1, 1048576),
    allowNetascii: bool(config.allowNetascii, true),
    publicHost: String(config.publicHost ?? '').trim(),
    httpBaseUrl: httpBase ?? '',
    ipAllow: CSV(config.ipAllow), ipDeny: CSV(config.ipDeny),
  };
  if (!Number.isInteger(cfg.port)) errors.push('PORT');
  if (!net.isIP(cfg.bindAddress)) errors.push('BIND_ADDRESS');
  if (!SOURCE_RE.test(cfg.source)) errors.push('SOURCE');
  if (rootPath === null) errors.push('ROOT_PATH');
  if (httpBase === null) errors.push('HTTP_BASE_URL');
  if (cfg.publicHost && !net.isIP(cfg.publicHost) && !HOST_RE.test(cfg.publicHost)) errors.push('PUBLIC_HOST');
  if (cfg.ipAllow.some((e) => !validIp(e)) || cfg.ipDeny.some((e) => !validIp(e))) errors.push('IP');
  return { cfg, errors: [...new Set(errors)] };
}

/** Empreinte de la partie réseau : un changement relie le port. */
export const networkSignature = (c) => `${c.port}|${c.bindAddress}`;
/** Empreinte de ce qui change le comportement des transferts (source, racine, écriture) : le cache de source est alors vidé. */
export const policySignature = (c) => JSON.stringify([c.source, c.rootPath, c.readOnly]);

/** Adresse du serveur à annoncer au DHCP : réglage explicite, sinon l'adresse d'écoute si elle est précise. `null` sinon. */
export function serverAddressOf(cfg, envPublicHost = '') {
  if (cfg.publicHost) return cfg.publicHost;
  if (envPublicHost) return envPublicHost;
  return cfg.bindAddress && !['0.0.0.0', '::'].includes(cfg.bindAddress) ? cfg.bindAddress : null;
}
