// Validation des cibles et des entrées. Messages = codes (jamais de secret).
export class BastionError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export const MASK = '********';
export const OS_TYPES = ['linux', 'cisco-ios', 'cisco-aireos', 'freebsd'];
export const ENVIRONMENTS = ['dev', 'prod', 'network'];
export const ROLES = ['admin', 'operator'];

const HOST = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^[0-9a-fA-F:]+$/;
const USER = /^[A-Za-z0-9_][A-Za-z0-9_.@\\-]{0,63}$/;

/** IPv4 littérale interdite : loopback, link-local (métadonnées cloud), 0/8, multicast/réservé. */
export function isForbiddenIp(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return /^(::1?|fe80:)/i.test(host);
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 127 || a >= 224 || (a === 169 && b === 254);
}

export function checkEndpoint({ host, port, username }) {
  if (typeof host !== 'string' || !HOST.test(host) || host.includes('/')) throw new BastionError('invalid_host');
  if (isForbiddenIp(host) || /^localhost$/i.test(host)) throw new BastionError('forbidden_target');
  const p = port === undefined || port === null ? 22 : Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new BastionError('invalid_port');
  if (typeof username !== 'string' || !USER.test(username)) throw new BastionError('invalid_username');
  return { host, port: p, username };
}

/** Cible ad hoc fournie par l'utilisateur : identifiants en mémoire seulement ; empreinte de clé d'hôte OBLIGATOIRE (confirmée via /hostkey). */
export function normAdhoc(a = {}) {
  const ep = checkEndpoint(a);
  if (!a.password && !a.privateKey) throw new BastionError('invalid_auth');
  for (const k of ['password', 'privateKey', 'passphrase']) if (a[k] !== undefined && (typeof a[k] !== 'string' || a[k].length > 16384)) throw new BastionError('invalid_auth');
  if (typeof a.hostKeySha256 !== 'string' || !a.hostKeySha256) throw new BastionError('host_key_required');
  const osType = OS_TYPES.includes(a.osType) ? a.osType : 'linux';
  return { ...ep, name: `${ep.username}@${ep.host}`, osType, password: a.password || undefined, privateKey: a.privateKey || undefined, passphrase: a.passphrase || undefined, hostKeySha256: a.hostKeySha256, sourceModule: 'adhoc', sourceInstanceId: null };
}

export const dims = (cols, rows) => ({
  cols: Number.isInteger(cols) ? Math.min(500, Math.max(10, cols)) : 80,
  rows: Number.isInteger(rows) ? Math.min(200, Math.max(2, rows)) : 24,
});

/** targetId = "<module>:<instanceId>". */
export function parseTargetId(id) {
  const m = /^([a-z][a-z0-9-]{1,31}):([A-Za-z0-9_-]{1,64})$/.exec(String(id ?? ''));
  if (!m) throw new BastionError('invalid_target');
  return { sourceModule: m[1], sourceInstanceId: m[2] };
}
export const targetIdOf = (t) => `${t.sourceModule}:${t.sourceInstanceId}`;
