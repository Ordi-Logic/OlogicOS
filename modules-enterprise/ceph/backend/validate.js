// Validation stricte des entrées (listes blanches). Les erreurs exposées sont des codes, jamais de texte brut.
export class CephError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

const HOST = /^(?!-)[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^[0-9a-fA-F:]{2,45}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;          // pool, image, snapshot, fs, utilisateur RGW, hôte
const ENTITY = /^[a-z]+\.[A-Za-z0-9._-]{1,64}$/;            // client.admin, osd.3…
const FLAGS = ['noout', 'noin', 'nodown', 'noup', 'norebalance', 'norecover', 'noscrub', 'nodeep-scrub', 'nobackfill', 'pause', 'notieragent'];
const DAEMON_ACTIONS = ['start', 'stop', 'restart', 'redeploy'];
const OSD_MARKS = ['in', 'out', 'down'];

export const FLAG_LIST = FLAGS;

export function name(v) {
  if (typeof v !== 'string' || !NAME.test(v)) throw new CephError('invalid_input');
  return v;
}
/** `pool/image` ou `pool/namespace/image`. */
export function imageSpec(v) {
  if (typeof v !== 'string') throw new CephError('invalid_input');
  const parts = v.split('/');
  if (parts.length < 2 || parts.length > 3 || !parts.every((p) => NAME.test(p))) throw new CephError('invalid_input');
  return v;
}
export function entity(v) {
  if (typeof v !== 'string' || !ENTITY.test(v)) throw new CephError('invalid_input');
  return v;
}
export function osdId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100_000) throw new CephError('invalid_input');
  return n;
}
export function osdMark(v) {
  if (!OSD_MARKS.includes(v)) throw new CephError('invalid_input');
  return v;
}
export function daemonAction(v) {
  if (!DAEMON_ACTIONS.includes(v)) throw new CephError('invalid_input');
  return v;
}
export function flags(list) {
  if (!Array.isArray(list) || list.length > FLAGS.length || !list.every((f) => FLAGS.includes(f))) throw new CephError('invalid_input');
  return [...new Set(list)];
}
export function clampInt(v, min, max, dflt) {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : dflt;
}
export function weight(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new CephError('invalid_input');
  return n;
}
export function pgNum(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65_536 || (n & (n - 1)) !== 0) throw new CephError('invalid_input'); // puissance de 2
  return n;
}
export function enumOf(v, list) {
  if (!list.includes(v)) throw new CephError('invalid_input');
  return v;
}
/** Confirmation explicite d'une suppression : le nom saisi doit être identique à la cible. */
export function confirmName(target, confirm) {
  if (confirm !== target) throw new CephError('confirmation_required');
  return target;
}

export function baseUrlOf(cfg) {
  const host = typeof cfg.host === 'string' ? cfg.host.trim() : '';
  const port = cfg.port === undefined || cfg.port === '' ? 8443 : Number(cfg.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CephError('invalid_target');
  if (HOST.test(host)) return `https://${host}:${port}/`;
  if (IPV6.test(host)) return `https://[${host}]:${port}/`;
  throw new CephError('invalid_target');
}
