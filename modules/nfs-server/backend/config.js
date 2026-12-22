import net from 'node:net';

/** Configuration d'un serveur NFS : lecture tolérante de `instance.config` → objet validé. Aucune E/S. */

const CSV = (v) => String(v ?? '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
const bool = (v, d = false) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true');
const int = (v, d, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : d; };

export const SOURCE_RE = /^[a-z][a-z0-9-]{0,60}:[A-Za-z0-9_-]{1,64}$/;
export const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const LEVELS = ['none', 'read', 'write'];
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const U32 = 0xffffffff;

export function ipMatcher(list) {
  const bl = new net.BlockList(); let any = false;
  for (const e of list) {
    const [addr, bits] = e.split('/');
    const fam = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
    if (!fam) continue;
    try { if (bits === undefined) bl.addAddress(addr, fam); else bl.addSubnet(addr, Number(bits), fam); any = true; } catch { /* entrée ignorée */ }
  }
  const norm = (ip) => String(ip).replace(/^::ffff:/i, '');
  return { any, test: (ip) => { const a = norm(ip); try { return bl.check(a, net.isIPv6(a) ? 'ipv6' : 'ipv4'); } catch { return false; } } };
}
const validIp = (e) => { const [a, b] = String(e).split('/'); return (net.isIPv4(a) && (b === undefined || (/^\d+$/.test(b) && +b <= 32))) || (net.isIPv6(a) && (b === undefined || (/^\d+$/.test(b) && +b <= 128))); };

/** Chemin relatif : jamais de `..`, jamais absolu, jamais de caractère de contrôle. */
export function cleanRel(p) {
  const parts = String(p ?? '').replaceAll('\\', '/').split('/').filter((s) => s && s !== '.');
  // eslint-disable-next-line no-control-regex
  if (parts.some((s) => s === '..' || /[\x00-\x1f\x7f]/.test(s))) return null;
  return parts.join('/');
}

/**
 * Correspondance identité NFS → compte OlogicOS, une par ligne : `uid=idUtilisateur` ou `uid:gid=idUtilisateur`.
 * Sans `gid`, tout gid convient. Aucun secret : AUTH_SYS ne prouve rien, la frontière réelle est l'IP autorisée.
 */
export function parseIdmap(text) {
  const out = []; const errors = [];
  for (const line of String(text ?? '').split('\n').map((s) => s.replace(/\r$/, '').trim()).filter((s) => s && !s.startsWith('#'))) {
    const m = /^(\d{1,10})(?::(\d{1,10}))?\s*=\s*([A-Za-z0-9_-]{1,64})$/.exec(line);
    if (!m || Number(m[1]) > U32 || (m[2] !== undefined && Number(m[2]) > U32)) { errors.push('IDMAP_LINE'); continue; }
    out.push({ uid: Number(m[1]), gid: m[2] === undefined ? null : Number(m[2]), userId: m[3] });
  }
  if (out.length > 500) errors.push('IDMAP_TOO_MANY');
  return { idmap: out.slice(0, 500), errors: [...new Set(errors)] };
}

export function parseExports(raw) {
  const errors = [];
  let arr = [];
  if (Array.isArray(raw)) arr = raw;
  else if (String(raw ?? '').trim()) { try { arr = JSON.parse(String(raw)); } catch { return { exports: [], errors: ['EXPORTS_JSON'] }; } }
  if (!Array.isArray(arr)) return { exports: [], errors: ['EXPORTS_JSON'] };
  if (arr.length > 64) return { exports: [], errors: ['EXPORTS_TOO_MANY'] };
  const out = []; const seen = new Set();
  for (const m of arr) {
    const name = String(m?.name ?? '').replace(/^\/+/, '').trim();
    if (!NAME_RE.test(name)) { errors.push('EXPORT_NAME'); continue; }
    if (seen.has(name.toLowerCase())) { errors.push('EXPORT_DUP'); continue; }
    seen.add(name.toLowerCase());
    const source = String(m?.source ?? '').trim();
    if (!SOURCE_RE.test(source)) errors.push('EXPORT_SOURCE');
    const access = LEVELS.includes(m?.access) ? m.access : null;
    if (!access) errors.push('EXPORT_ACCESS');
    const rootPath = cleanRel(m?.rootPath);
    if (rootPath === null) errors.push('EXPORT_ROOT');
    const users = Array.isArray(m?.users) ? m.users.map((u) => String(u).trim()).filter(Boolean) : [];
    if (users.some((u) => !USER_ID_RE.test(u))) errors.push('EXPORT_USERS');
    const ipAllow = Array.isArray(m?.ipAllow) ? m.ipAllow.map((s) => String(s).trim()).filter(Boolean) : CSV(m?.ipAllow);
    const ipDeny = Array.isArray(m?.ipDeny) ? m.ipDeny.map((s) => String(s).trim()).filter(Boolean) : CSV(m?.ipDeny);
    if ([...ipAllow, ...ipDeny].some((e) => !validIp(e))) errors.push('IP');
    const userFolder = m?.userFolder === true || m?.userFolder === 'true';
    out.push({ name, source, access: access ?? 'none', rootPath: rootPath ?? '', users, userFolder, ipAllow, ipDeny });
  }
  return { exports: out, errors: [...new Set(errors)] };
}

/** @returns {{ cfg: object, errors: string[] }} `errors` = codes génériques (PORT, EXPORTS_JSON, EXPORT_NAME, IDMAP_LINE…). */
export function readConfig(config = {}) {
  const errors = [];
  const ex = parseExports(config.exports); errors.push(...ex.errors);
  const map = parseIdmap(config.idmap); errors.push(...map.errors);
  const cfg = {
    port: int(config.port ?? 2049, NaN, 1, 65535),
    portmapPort: int(config.portmapPort ?? 0, NaN, 0, 65535),
    bindAddress: String(config.bindAddress ?? '').trim() || '0.0.0.0',
    authMode: config.authMode === 'idmap' ? 'idmap' : 'guest',
    squash: config.squash === 'all' || config.squash === 'none' ? config.squash : 'root',
    allowGuestWrite: bool(config.allowGuestWrite),
    anonFallback: bool(config.anonFallback),
    anonUid: int(config.anonUid, 65534, 0, U32),
    anonGid: int(config.anonGid, 65534, 0, U32),
    maxConnections: int(config.maxConnections, 100, 1, 2000),
    connectionsPerMin: int(config.connectionsPerMin, 120, 0, 100000),
    maxFileMb: int(config.maxFileMb, 4096, 1, 1048576),
    ipAllow: CSV(config.ipAllow), ipDeny: CSV(config.ipDeny),
    idmap: map.idmap,
    exports: ex.exports,
  };
  if (!Number.isInteger(cfg.port)) errors.push('PORT');
  if (!Number.isInteger(cfg.portmapPort)) errors.push('PORTMAP_PORT');
  else if (cfg.portmapPort === cfg.port) errors.push('PORTMAP_PORT');
  if (!net.isIP(cfg.bindAddress)) errors.push('BIND_ADDRESS');
  if (cfg.ipAllow.some((e) => !validIp(e)) || cfg.ipDeny.some((e) => !validIp(e))) errors.push('IP');
  if (cfg.exports.length === 0 && !errors.includes('EXPORTS_JSON')) errors.push('EXPORTS_EMPTY');
  if (cfg.authMode === 'guest' && cfg.exports.some((m) => m.userFolder)) errors.push('EXPORT_USERFOLDER_GUEST');
  if (cfg.authMode === 'idmap' && cfg.idmap.length === 0 && !cfg.anonFallback) errors.push('NO_IDMAP');
  return { cfg, errors: [...new Set(errors)] };
}

/** Empreinte de la partie réseau : un changement relie les ports. */
export const networkSignature = (c) => `${c.port}|${c.portmapPort}|${c.bindAddress}`;
/** Empreinte de tout ce qui change le comportement des clients déjà connectés (ils sont alors déconnectés). */
export const policySignature = (c, extra = []) => JSON.stringify([c.authMode, c.squash, c.allowGuestWrite, c.anonFallback, c.anonUid, c.anonGid, c.idmap, c.exports, extra]);
