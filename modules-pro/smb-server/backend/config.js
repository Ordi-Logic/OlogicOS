import net from 'node:net';
import { splitPath } from './smb/vfs.js';

/** Configuration d'un serveur SMB : lecture tolérante de `instance.config` → objet validé. Aucune E/S. */

const CSV = (v) => String(v ?? '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
const bool = (v, d = false) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true');
const int = (v, d, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : d; };

export const SOURCE_RE = /^[a-z][a-z0-9-]{0,60}:[A-Za-z0-9_-]{1,64}$/;
export const ACCOUNT_RE = /^[A-Za-z0-9._@-]{1,64}$/;
export const LEVELS = ['none', 'read', 'write'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;
const SERVER_RE = /^[A-Za-z0-9-]{1,15}$/;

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

/** Chemin relatif d'un point de montage : jamais de `..`, jamais absolu, jamais de caractère de contrôle. */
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
    if (!ACCOUNT_RE.test(name)) { errors.push('ACCOUNT_NAME'); continue; }
    if (password.length < 8 || password.length > 256) { errors.push('ACCOUNT_PASSWORD'); continue; }
    if (out.some((a) => a.name.toLowerCase() === name.toLowerCase())) { errors.push('ACCOUNT_DUP'); continue; }
    out.push({ name, password });
  }
  return { accounts: out, errors: [...new Set(errors)] };
}

export const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Identifiants des comptes OlogicOS autorisés (liste séparée par des virgules). Aucun mot de passe : il est porté par la fiche de l'utilisateur. */
export function parseOlogicosUsers(text) {
  const ids = [...new Set(CSV(text))];
  return { ids, errors: ids.length > 200 || ids.some((i) => !USER_ID_RE.test(i)) ? ['OLOGICOS_ACCOUNT_ID'] : [] };
}

export function parseMounts(raw) {
  const errors = [];
  let arr = [];
  if (Array.isArray(raw)) arr = raw;
  else if (String(raw ?? '').trim()) { try { arr = JSON.parse(String(raw)); } catch { return { mounts: [], errors: ['MOUNTS_JSON'] }; } }
  if (!Array.isArray(arr)) return { mounts: [], errors: ['MOUNTS_JSON'] };
  if (arr.length > 64) return { mounts: [], errors: ['MOUNTS_TOO_MANY'] };
  const mounts = []; const seen = new Set();
  for (const m of arr) {
    // Nom vide = racine du partage (au plus une) ; les autres montages se superposent à elle et masquent l'entrée homonyme.
    const name = String(m?.name ?? '').replace(/^[\\/]+/, '').trim();
    if (name !== '') {
      if (!NAME_RE.test(name) || /[. ]$/.test(name)) { errors.push('MOUNT_NAME'); continue; }
      try { if (splitPath(name).length !== 1) throw new Error('x'); } catch { errors.push('MOUNT_NAME'); continue; }
    }
    if (seen.has(name.toLowerCase())) { errors.push(name === '' ? 'MOUNT_ROOT_DUP' : 'MOUNT_DUP'); continue; }
    seen.add(name.toLowerCase());
    const source = String(m?.source ?? '').trim();
    if (!SOURCE_RE.test(source)) errors.push('MOUNT_SOURCE');
    const access = LEVELS.includes(m?.access) ? m.access : null;
    if (!access) errors.push('MOUNT_ACCESS');
    const rootPath = cleanRel(m?.rootPath);
    if (rootPath === null) errors.push('MOUNT_ROOT');
    const users = Array.isArray(m?.users) ? m.users.map((u) => String(u).trim()).filter(Boolean) : [];
    if (users.some((u) => !ACCOUNT_RE.test(u))) errors.push('MOUNT_USERS');
    const userFolder = m?.userFolder === true || m?.userFolder === 'true';
    mounts.push({ name, source, access: access ?? 'none', rootPath: rootPath ?? '', users, userFolder });
  }
  return { mounts, errors: [...new Set(errors)] };
}

/** @returns {{ cfg: object, errors: string[] }} `errors` = codes génériques (PORT, MOUNTS_JSON, MOUNT_NAME, ACCOUNT_*…). */
export function readConfig(config = {}) {
  const errors = [];
  const accountsParsed = parseAccounts(config.accounts);
  errors.push(...accountsParsed.errors);
  const olo = parseOlogicosUsers(config.ologicosUsers);
  errors.push(...olo.errors);
  const oloGroups = parseOlogicosUsers(config.ologicosGroups);
  if (oloGroups.errors.length) errors.push('OLOGICOS_GROUP_ID');
  const mountsParsed = parseMounts(config.mounts);
  errors.push(...mountsParsed.errors);
  const cfg = {
    port: int(config.port ?? 445, NaN, 1, 65535),
    bindAddress: String(config.bindAddress ?? '').trim() || '0.0.0.0',
    serverName: String(config.serverName ?? '').trim().toUpperCase() || 'OLOGICOS',
    workgroup: String(config.workgroup ?? '').trim().toUpperCase() || 'WORKGROUP',
    shareName: String(config.shareName ?? '').trim() || 'share',
    authMode: config.authMode === 'users' || config.authMode === 'ologicos' ? config.authMode : 'guest',
    allowGuestWrite: bool(config.allowGuestWrite),
    signing: config.signing === 'enabled' ? 'enabled' : 'required',
    maxConnections: int(config.maxConnections, 100, 1, 2000),
    connectionsPerMin: int(config.connectionsPerMin, 120, 0, 100000),
    maxFileMb: int(config.maxFileMb, 4096, 1, 1048576),
    trustedProxies: [],
    ipAllow: CSV(config.ipAllow), ipDeny: CSV(config.ipDeny),
    accounts: accountsParsed.accounts,
    ologicosUsers: olo.ids,
    ologicosGroups: oloGroups.ids,
    mounts: mountsParsed.mounts,
  };
  if (!Number.isInteger(cfg.port)) errors.push('PORT');
  if (!net.isIP(cfg.bindAddress)) errors.push('BIND_ADDRESS');
  if (!SERVER_RE.test(cfg.serverName)) errors.push('SERVER_NAME');
  if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{0,79}$/.test(cfg.shareName) || cfg.shareName.toLowerCase() === 'ipc$') errors.push('SHARE_NAME');
  if (cfg.ipAllow.some((e) => !validIp(e)) || cfg.ipDeny.some((e) => !validIp(e))) errors.push('IP');
  if (cfg.mounts.length === 0 && !errors.includes('MOUNTS_JSON')) errors.push('MOUNTS_EMPTY');
  if (cfg.authMode === 'guest' && cfg.mounts.some((m) => m.userFolder)) errors.push('MOUNT_USERFOLDER_GUEST');
  if (cfg.authMode === 'ologicos' && cfg.accounts.length + cfg.ologicosUsers.length + cfg.ologicosGroups.length === 0) errors.push('NO_ACCOUNTS');
  if (cfg.authMode === 'users') {
    if (cfg.accounts.length === 0) errors.push('NO_ACCOUNTS');
    const names = new Set(cfg.accounts.map((a) => a.name.toLowerCase()));
    if (cfg.mounts.some((m) => m.users.some((u) => !names.has(u.toLowerCase())))) errors.push('MOUNT_USER_UNKNOWN');
  }
  return { cfg, errors: [...new Set(errors)] };
}

/** Empreinte de la partie réseau : un changement relie le port. */
export const networkSignature = (c) => `${c.port}|${c.bindAddress}`;
/** Empreinte de tout ce qui change le comportement des sessions déjà ouvertes (elles sont alors fermées). */
export const policySignature = (c, extra = []) => JSON.stringify([c.authMode, c.signing, c.allowGuestWrite, c.shareName, c.serverName, c.mounts, c.accounts.map((a) => a.name), extra]);
