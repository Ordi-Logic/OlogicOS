// Validation des entrées : toute valeur qui part vers un shell distant passe ici, puis par shellQuote().
// Les erreurs exposées sont des codes (jamais de message brut, jamais de secret).
export class LhmError extends Error {
  constructor(code, extra) { super(code); this.code = code; Object.assign(this, extra); }
}
const bad = (code = 'invalid_input') => new LhmError(code);

const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^[0-9A-Fa-f:.]{2,45}$/;
const USER = /^[A-Za-z_][A-Za-z0-9_.@-]{0,63}$/;
const UNIT = /^[A-Za-z0-9@:._\\-]{1,200}\.(service|socket|timer|mount|target)$/;
const PKG = /^[A-Za-z0-9][A-Za-z0-9+._:~-]{0,127}$/;

export const MASK = '********';
export const MAX_PACKAGES = 500;

const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v !== null && v !== undefined ? Math.round(Math.min(Math.max(n, lo), hi)) : d; };
const bool = (v, d) => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : d);
const secret = (v) => (typeof v === 'string' && v && v !== MASK && !/\0/.test(v) ? v : undefined);

/** Normalise la configuration d'instance. Lève `invalid_target` / `invalid_auth`. */
export function normConfig(cfg = {}) {
  const host = typeof cfg.host === 'string' ? cfg.host.trim() : '';
  if (!HOST.test(host) && !IPV6.test(host)) throw bad('invalid_target');
  const username = typeof cfg.username === 'string' ? cfg.username.trim() : '';
  if (!USER.test(username)) throw bad('invalid_target');
  const authType = cfg.authType === 'password' ? 'password' : 'privateKey';
  const password = secret(cfg.password);
  const privateKey = secret(cfg.privateKey);
  if (authType === 'password' && !password) throw bad('invalid_auth');
  if (authType === 'privateKey' && !privateKey) throw bad('invalid_auth');
  const pin = typeof cfg.sshHostKeySha256 === 'string' ? cfg.sshHostKeySha256.trim() : '';
  return {
    host, sshPort: num(cfg.sshPort, 22, 1, 65535), username, authType,
    password: authType === 'password' ? password : undefined,
    privateKey: authType === 'privateKey' ? privateKey : undefined,
    sudoPassword: secret(cfg.sudoPassword),
    hostKeySha256: pin || undefined,
    autoRefreshUpdates: bool(cfg.autoRefreshUpdates, true),
    updatesEveryMs: num(cfg.updatesCheckIntervalHours, 6, 1, 24) * 3_600_000,
    pollMs: num(cfg.pollingIntervalSec, 30, 10, 3600) * 1000,
  };
}

export const checkUnit = (u) => { if (typeof u !== 'string' || !UNIT.test(u)) throw bad('invalid_unit'); return u; };
export const SERVICE_ACTIONS = ['start', 'stop', 'restart', 'reload'];
export const checkServiceAction = (a) => { if (!SERVICE_ACTIONS.includes(a)) throw bad('invalid_action'); return a; };
export const checkLines = (n, d = 50) => num(n, d, 1, 500);
export const checkPid = (p) => { const n = Number(p); if (!Number.isInteger(n) || n < 2 || n > 4_194_304) throw bad('invalid_pid'); return n; };
export const SIGNALS = ['TERM', 'KILL'];
export const checkSignal = (s) => { if (!SIGNALS.includes(s)) throw bad('invalid_signal'); return s; };
export const SCOPES = ['security', 'selection', 'all'];
export const checkScope = (s) => { if (!SCOPES.includes(s)) throw bad('invalid_scope'); return s; };
export function checkPackages(list) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_PACKAGES) throw bad('invalid_packages');
  const out = [...new Set(list.map((p) => (typeof p === 'string' ? p.trim() : '')))];
  if (!out.every((p) => PKG.test(p))) throw bad('invalid_packages');
  return out;
}
export const checkSort = (s) => (s === 'mem' ? 'mem' : 'cpu');
