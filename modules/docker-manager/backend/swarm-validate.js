// Validation des entrées Swarm. Erreurs = codes (DmError), jamais de message brut ni de secret.
import { DmError, isImageRef, isContainerRef } from './validate.js';

const bad = (code = 'invalid_input') => new DmError(code);
const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const IPV6 = /^\[?[0-9A-Fa-f:.]{2,45}\]?$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const LABEL_KEY = /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,127}$/;
const CONSTRAINT = /^[A-Za-z0-9_.\-/\[\]]{1,128}\s*(==|!=)\s*[A-Za-z0-9_.\-/:]{1,128}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

export const NODE_AVAILABILITY = ['active', 'pause', 'drain'];
export const NODE_ROLES = ['worker', 'manager'];
export const MAX_REPLICAS = 1000;
export const SWARM_PORT = 2377;

/** Adresse `hôte`, `hôte:port` ou `[v6]:port` → { host, port } (port facultatif). Refuse tout autre caractère. */
export function addr(v, { defaultPort } = {}) {
  if (typeof v !== 'string' || !v.trim() || v.length > 260 || /\0/.test(v)) throw bad('invalid_address');
  const s = v.trim();
  let host = s; let port = null;
  const m = /^(\[[0-9A-Fa-f:.]+\]|[^:]+):(\d{1,5})$/.exec(s);
  if (m) { host = m[1]; port = Number(m[2]); }
  else if (s.includes(':') && !IPV6.test(s)) throw bad('invalid_address');
  if (port !== null && (port < 1 || port > 65535)) throw bad('invalid_address');
  if (!HOST.test(host) && !IPV6.test(host)) throw bad('invalid_address');
  return { host, port: port ?? defaultPort ?? null, text: `${host}${(port ?? defaultPort) ? `:${port ?? defaultPort}` : ''}` };
}

export const swarmName = (s) => { if (typeof s !== 'string' || !NAME.test(s)) throw bad('invalid_name'); return s; };
export const ref = (s) => { if (typeof s !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(s)) throw bad('invalid_input'); return s; };
export const replicas = (n) => { const v = Number(n); if (!Number.isInteger(v) || v < 0 || v > MAX_REPLICAS) throw bad('invalid_replicas'); return v; };
export const enumOf = (v, list) => { if (!list.includes(v)) throw bad('invalid_input'); return v; };

export function labels(l = {}) {
  if (l === null || typeof l !== 'object' || Array.isArray(l)) throw bad('invalid_input');
  const out = {};
  const e = Object.entries(l);
  if (e.length > 50) throw bad('invalid_input');
  for (const [k, v] of e) {
    if (!LABEL_KEY.test(k) || typeof v !== 'string' || v.length > 1024 || /\0/.test(v) || k.startsWith('com.docker.swarm.')) throw bad('invalid_input');
    out[k] = v;
  }
  return out;
}

export function constraints(list = []) {
  if (!Array.isArray(list) || list.length > 20) throw bad('invalid_constraint');
  return list.map((c) => { if (typeof c !== 'string' || !CONSTRAINT.test(c.trim())) throw bad('invalid_constraint'); return c.trim(); });
}

export function swarmPorts(list = []) {
  if (!Array.isArray(list) || list.length > 20) throw bad('invalid_port');
  return list.map((p) => {
    const target = Number(p?.target ?? p?.containerPort); const published = p?.published ?? p?.hostPort;
    const pub = published === undefined || published === '' || published === null ? undefined : Number(published);
    const proto = p?.protocol ?? 'tcp'; const mode = p?.mode ?? 'ingress';
    if (!Number.isInteger(target) || target < 1 || target > 65535 || (pub !== undefined && (!Number.isInteger(pub) || pub < 1 || pub > 65535))) throw bad('invalid_port');
    if (!['tcp', 'udp', 'sctp'].includes(proto) || !['ingress', 'host'].includes(mode)) throw bad('invalid_port');
    return { Protocol: proto, TargetPort: target, ...(pub ? { PublishedPort: pub } : {}), PublishMode: mode };
  });
}

/** Variables d'environnement [{ key, value }] → ['K=V']. Les valeurs ne sont jamais journalisées. */
export function envs(list = []) {
  if (!Array.isArray(list) || list.length > 200) throw bad('invalid_env');
  return list.map((e) => {
    if (typeof e?.key !== 'string' || !ENV_KEY.test(e.key) || typeof (e.value ?? '') !== 'string' || (e.value ?? '').length > 16384 || (e.value ?? '').includes('\0')) throw bad('invalid_env');
    return `${e.key}=${e.value ?? ''}`;
  });
}

export function imageRef(s) { if (!isImageRef(s)) throw bad('invalid_image'); return s; }
export const isRef = isContainerRef;

export function limits({ memoryMb, cpu } = {}) {
  const out = {};
  if (memoryMb !== undefined && memoryMb !== null && memoryMb !== '') { const m = Number(memoryMb); if (!Number.isFinite(m) || m < 4 || m > 4_194_304) throw bad('invalid_limit'); out.MemoryBytes = Math.round(m * 1048576); }
  if (cpu !== undefined && cpu !== null && cpu !== '') { const c = Number(cpu); if (!Number.isFinite(c) || c <= 0 || c > 256) throw bad('invalid_limit'); out.NanoCPUs = Math.round(c * 1e9); }
  return out;
}

/** Retire l'empreinte `@sha256:…` ajoutée par le démon pour l'affichage. */
export const imageName = (s) => String(s ?? '').replace(/@sha256:[0-9a-f]{64}$/, '');
