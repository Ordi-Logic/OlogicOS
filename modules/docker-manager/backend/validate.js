// Validation des entrées : tout identifiant destiné à Docker passe ici. Erreurs exposées = codes (jamais de message brut ni de secret).
export class DmError extends Error {
  constructor(code, extra) { super(code); this.code = code; Object.assign(this, extra); }
}
const bad = (code = 'invalid_input') => new DmError(code);

export const MASK = '********';
export const CONNECTION_TYPES = ['ssh', 'local-socket', 'tcp-proxy'];
export const CONTAINER_ACTIONS = ['start', 'stop', 'restart', 'pause', 'unpause'];
export const MCP_ACTIONS = ['start', 'stop', 'restart'];
export const STACK_ACTIONS = ['start', 'stop', 'restart'];
export const PRUNE_KINDS = ['images', 'volumes', 'networks'];

const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^[0-9A-Fa-f:.]{2,45}$/;
const USER = /^[A-Za-z_][A-Za-z0-9_.@-]{0,63}$/;
const CONTAINER_REF = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const IMAGE_REF = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,255}$/;
const STACK = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const SENSITIVE_KEY = /(PASSWORD|PASSWD|SECRET|TOKEN|KEY|CREDENTIAL)/i;

const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v !== null && v !== undefined ? Math.round(Math.min(Math.max(n, lo), hi)) : d; };
const bool = (v, d) => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : d);
const secret = (v) => (typeof v === 'string' && v && v !== MASK && !/\0/.test(v) ? v : undefined);
const text = (v, max) => (typeof v === 'string' && v.trim() && !/\0/.test(v) ? v.trim().slice(0, max) : undefined);

export const isContainerRef = (s) => typeof s === 'string' && CONTAINER_REF.test(s);
export const isImageRef = (s) => typeof s === 'string' && IMAGE_REF.test(s);
export const isStackName = (s) => typeof s === 'string' && STACK.test(s);
export const isSensitiveKey = (k) => SENSITIVE_KEY.test(String(k));

export function containerRef(s) { if (!isContainerRef(s)) throw bad('invalid_container'); return s; }
export function clampTail(v, dflt = 200, max = 5000) { return num(v, dflt, 1, max); }

/** Normalise la configuration d'instance. Lève `invalid_target` / `invalid_auth`. Les valeurs « ******** » ne sont jamais utilisées. */
export function normConfig(cfg = {}) {
  const connectionType = CONNECTION_TYPES.includes(cfg.connectionType) ? cfg.connectionType : 'ssh';
  const pollSec = num(cfg.pollingIntervalSec, 15, 5, 3600);
  const out = { connectionType, pollMs: pollSec * 1000, pollingIntervalSec: pollSec };
  if (connectionType === 'local-socket') {
    out.socketPath = text(cfg.socketPath, 255) ?? '/var/run/docker.sock';
    return out; // le chemin est validé (liste blanche) par le connecteur
  }
  const host = text(cfg.host, 253) ?? '';
  if (!HOST.test(host) && !IPV6.test(host)) throw bad('invalid_target');
  out.host = host;
  if (connectionType === 'ssh') {
    const username = text(cfg.username, 64) ?? '';
    if (!USER.test(username)) throw bad('invalid_target');
    out.username = username;
    out.port = num(cfg.port, 22, 1, 65535);
    out.authType = cfg.authType === 'password' ? 'password' : 'privateKey';
    out.password = secret(cfg.password); out.privateKey = secret(cfg.privateKey); out.passphrase = secret(cfg.passphrase);
    if (out.authType === 'password') { if (!out.password) throw bad('invalid_auth'); out.privateKey = undefined; }
    else if (!out.privateKey) throw bad('invalid_auth');
    out.hostKeySha256 = text(cfg.sshHostKeySha256 ?? cfg.hostKeySha256, 128);
  } else {
    const tls = bool(cfg.tlsEnabled, false);
    out.port = num(cfg.port, tls ? 2376 : 2375, 1, 65535);
    out.tls = { enabled: tls, ca: text(cfg.tlsCa, 20000), cert: text(cfg.tlsCert, 20000), key: secret(cfg.tlsKey) };
  }
  return out;
}

/** Cible du connecteur `docker` (secrets en clair : backend uniquement, jamais journalisée). */
export function targetOf(cfg) {
  const c = normConfig(cfg);
  return {
    connectionType: c.connectionType, socketPath: c.socketPath, host: c.host, port: c.port, username: c.username,
    password: c.password, privateKey: c.privateKey, passphrase: c.passphrase, hostKeySha256: c.hostKeySha256, tls: c.tls,
  };
}

/** Variables d'environnement `K=V` → [{ key, value, sensitive }] ; valeur masquée côté serveur sauf `reveal`. */
export function envList(env = [], reveal = false) {
  return (Array.isArray(env) ? env : []).map((e) => {
    const s = String(e); const i = s.indexOf('=');
    const key = i < 0 ? s : s.slice(0, i); const value = i < 0 ? '' : s.slice(i + 1);
    const sensitive = isSensitiveKey(key) || /:\/\/[^/\s:@]+:[^/\s@]+@/.test(value); // URL avec identifiants
    return { key, value: sensitive && !reveal ? MASK : value, sensitive };
  });
}
