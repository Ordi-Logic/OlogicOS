import net from 'node:net';
import { mountSegments } from './ftp/vfs.js';

/** Configuration d'un serveur FTP : lecture tolérante de `instance.config` → objet validé. Aucune E/S. */

const CSV = (v) => String(v ?? '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
const bool = (v, d = false) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true');
const int = (v, d, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : d; };

export const SOURCE_RE = /^[a-z][a-z0-9-]{0,60}:[A-Za-z0-9_-]{1,64}$/;
export const ACCOUNT_RE = /^[A-Za-z0-9._@-]{1,64}$/;
export const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const LEVELS = ['none', 'read', 'write'];
export const MAX_PASV_PORTS = 1000;
export const MAX_MOUNT_DEPTH = 4;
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

/** Chemin relatif d'un point de montage dans sa source : jamais de `..`, jamais absolu, jamais de caractère de contrôle. */
export function cleanRel(p) {
  const parts = String(p ?? '').replaceAll('\\', '/').split('/').filter((s) => s && s !== '.');
  // eslint-disable-next-line no-control-regex
  if (parts.some((s) => s === '..' || /[\x00-\x1f\x7f]/.test(s))) return null;
  return parts.join('/');
}

/** `nom:motdepasse`, un par ligne. Les mots de passe ne sortent jamais de cette fonction vers un journal ou une erreur. */
export function parseAccounts(text) {
  const out = []; const errors = [];
  for (const line of String(text ?? '').split('\n').map((s) => s.replace(/\r$/, '')).filter((s) => s.trim())) {
    const i = line.indexOf(':');
    const name = i > 0 ? line.slice(0, i).trim() : '';
    const password = i > 0 ? line.slice(i + 1) : '';
    if (!ACCOUNT_RE.test(name) || ['anonymous', 'ftp'].includes(name.toLowerCase())) { errors.push('ACCOUNT_NAME'); continue; }
    if (password.length < 8 || password.length > 256) { errors.push('ACCOUNT_PASSWORD'); continue; }
    if (out.some((a) => a.name.toLowerCase() === name.toLowerCase())) { errors.push('ACCOUNT_DUP'); continue; }
    out.push({ name, password });
  }
  return { accounts: out, errors: [...new Set(errors)] };
}

export function parseOlogicosUsers(text) {
  const ids = [...new Set(CSV(text))];
  return { ids, errors: ids.length > 200 || ids.some((i) => !USER_ID_RE.test(i)) ? ['OLOGICOS_ACCOUNT_ID'] : [] };
}

/**
 * Montages : arbre. `name` vide = racine `/` (au plus une) ; sinon chemin de montage (`docs`, `media/photos`, 4 niveaux max).
 * Un sous-montage se superpose à l'arbre et masque l'entrée homonyme de son parent.
 */
export function parseMounts(raw) {
  const errors = [];
  let arr = [];
  if (Array.isArray(raw)) arr = raw;
  else if (String(raw ?? '').trim()) { try { arr = JSON.parse(String(raw)); } catch { return { mounts: [], errors: ['MOUNTS_JSON'] }; } }
  if (!Array.isArray(arr)) return { mounts: [], errors: ['MOUNTS_JSON'] };
  if (arr.length > 64) return { mounts: [], errors: ['MOUNTS_TOO_MANY'] };
  const mounts = []; const seen = new Set();
  for (const m of arr) {
    const segs = mountSegments(m?.name);
    if (!segs || segs.length > MAX_MOUNT_DEPTH) { errors.push('MOUNT_PATH'); continue; }
    const key = segs.join('/').toLowerCase();
    if (seen.has(key)) { errors.push(segs.length ? 'MOUNT_DUP' : 'MOUNT_ROOT_DUP'); continue; }
    seen.add(key);
    const source = String(m?.source ?? '').trim();
    if (!SOURCE_RE.test(source)) errors.push('MOUNT_SOURCE');
    const access = LEVELS.includes(m?.access) ? m.access : null;
    if (!access) errors.push('MOUNT_ACCESS');
    const rootPath = cleanRel(m?.rootPath);
    if (rootPath === null) errors.push('MOUNT_ROOT');
    const users = Array.isArray(m?.users) ? m.users.map((u) => String(u).trim()).filter(Boolean) : [];
    if (users.some((u) => !ACCOUNT_RE.test(u))) errors.push('MOUNT_USERS');
    const userFolder = m?.userFolder === true || m?.userFolder === 'true';
    mounts.push({ name: segs.join('/'), path: segs, source, access: access ?? 'none', rootPath: rootPath ?? '', users, userFolder });
  }
  return { mounts, errors: [...new Set(errors)] };
}

/** @returns {{ cfg: object, errors: string[] }} `errors` = codes génériques. */
export function readConfig(config = {}) {
  const errors = [];
  const accountsParsed = parseAccounts(config.accounts); errors.push(...accountsParsed.errors);
  const olo = parseOlogicosUsers(config.ologicosUsers); errors.push(...olo.errors);
  const oloGroups = parseOlogicosUsers(config.ologicosGroups); if (oloGroups.errors.length) errors.push('OLOGICOS_GROUP_ID');
  const mountsParsed = parseMounts(config.mounts); errors.push(...mountsParsed.errors);
  const cfg = {
    port: int(config.port ?? 21, NaN, 1, 65535),
    bindAddress: String(config.bindAddress ?? '').trim() || '0.0.0.0',
    banner: String(config.banner ?? '').replace(/[\r\n\x00-\x1f]/g, ' ').trim().slice(0, 120) || 'OlogicOS FTP server ready.', // eslint-disable-line no-control-regex
    authMode: config.authMode === 'users' || config.authMode === 'ologicos' ? config.authMode : 'guest',
    allowGuestWrite: bool(config.allowGuestWrite),
    allowTwoFactor: bool(config.allowTwoFactor),
    tlsMode: config.tlsMode === 'optional' || config.tlsMode === 'required' ? config.tlsMode : 'off',
    tlsSource: config.tlsSource === 'selfsigned' ? 'selfsigned' : 'vault',
    certificatePem: typeof config.certificatePem === 'string' ? config.certificatePem : '',
    privateKeyPem: typeof config.privateKeyPem === 'string' ? config.privateKeyPem : '',
    passphrase: typeof config.passphrase === 'string' ? config.passphrase : '',
    passiveMinPort: int(config.passiveMinPort ?? 50000, NaN, 1024, 65535),
    passiveMaxPort: int(config.passiveMaxPort ?? 50100, NaN, 1024, 65535),
    publicHost: String(config.publicHost ?? '').trim(),
    maxConnections: int(config.maxConnections, 100, 1, 2000),
    maxPerIp: int(config.maxPerIp, 10, 0, 2000),
    connectionsPerMin: int(config.connectionsPerMin, 120, 0, 100000),
    idleTimeoutSec: int(config.idleTimeoutSec, 300, 30, 86400),
    maxFileMb: int(config.maxFileMb, 4096, 1, 1048576),
    ipAllow: CSV(config.ipAllow), ipDeny: CSV(config.ipDeny),
    accounts: accountsParsed.accounts, ologicosUsers: olo.ids, ologicosGroups: oloGroups.ids, mounts: mountsParsed.mounts,
  };
  if (!Number.isInteger(cfg.port)) errors.push('PORT');
  if (!net.isIP(cfg.bindAddress)) errors.push('BIND_ADDRESS');
  if (!Number.isInteger(cfg.passiveMinPort) || !Number.isInteger(cfg.passiveMaxPort) || cfg.passiveMaxPort < cfg.passiveMinPort || cfg.passiveMaxPort - cfg.passiveMinPort + 1 > MAX_PASV_PORTS) errors.push('PASSIVE_RANGE');
  else if (cfg.port >= cfg.passiveMinPort && cfg.port <= cfg.passiveMaxPort) errors.push('PASSIVE_RANGE');
  if (cfg.publicHost && !net.isIP(cfg.publicHost) && !HOST_RE.test(cfg.publicHost)) errors.push('PUBLIC_HOST');
  if (cfg.tlsMode !== 'off' && cfg.tlsSource === 'vault' && !(cfg.certificatePem && cfg.privateKeyPem)) errors.push('TLS_CERT_MISSING');
  if (cfg.ipAllow.some((e) => !validIp(e)) || cfg.ipDeny.some((e) => !validIp(e))) errors.push('IP');
  if (cfg.mounts.length === 0 && !errors.includes('MOUNTS_JSON')) errors.push('MOUNTS_EMPTY');
  if (cfg.authMode === 'guest') for (const m of cfg.mounts) m.userFolder = false; // sans identité, « dossier utilisateur » n'a pas de sens : ignoré (case masquée en UI)
  if (cfg.authMode === 'ologicos' && cfg.accounts.length + cfg.ologicosUsers.length + cfg.ologicosGroups.length === 0) errors.push('NO_ACCOUNTS');
  if (cfg.authMode === 'users') {
    if (cfg.accounts.length === 0) errors.push('NO_ACCOUNTS');
    const names = new Set(cfg.accounts.map((a) => a.name.toLowerCase()));
    if (cfg.mounts.some((m) => m.users.some((u) => !names.has(u.toLowerCase())))) errors.push('MOUNT_USER_UNKNOWN');
  }
  return { cfg, errors: [...new Set(errors)] };
}

/** Empreinte de la partie réseau : un changement relie le port de contrôle et la plage passive. */
export const networkSignature = (c) => `${c.port}|${c.bindAddress}|${c.passiveMinPort}-${c.passiveMaxPort}`;
/** Empreinte de ce qui change le comportement des sessions ouvertes (elles sont alors fermées). */
export const policySignature = (c, extra = []) => JSON.stringify([c.authMode, c.tlsMode, c.allowTwoFactor, c.tlsSource, c.certificatePem.length, c.certificatePem.slice(-64), c.privateKeyPem.length, c.allowGuestWrite, c.mounts, c.accounts.map((a) => a.name), extra]);
