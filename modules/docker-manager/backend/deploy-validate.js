// Validation stricte des entrées de déploiement (conteneur unitaire et Compose). Erreurs = DmError(code), jamais de valeur saisie.
import { DmError, isImageRef, isStackName, isSensitiveKey } from './validate.js';

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VOLUME_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;
const IPV6 = /^[0-9A-Fa-f:]{2,45}$/;
const LABEL_KEY = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$/;
export const FORBIDDEN_CAPS = new Set(['ALL', 'SYS_ADMIN', 'SYS_MODULE', 'SYS_PTRACE', 'DAC_READ_SEARCH', 'SYS_RAWIO', 'SYS_BOOT']);
export const DOCKER_SOCKETS = ['/var/run/docker.sock', '/run/docker.sock'];
export const RESTART = ['unless-stopped', 'always', 'on-failure', 'no'];
export const PULL = ['always', 'if-not-present'];

export const MAX_SERVICES = 50;
export const MAX_PORTS = 20;
export const MAX_PORT_BINDINGS = 1000; // total après expansion des plages
export const MAX_YAML = 256 * 1024;

const bad = (code = 'invalid_input') => new DmError(code);
const str = (v, max = 1024) => (typeof v === 'string' && v.length <= max && !v.includes('\0') ? v : null);

export const isName = (s) => typeof s === 'string' && NAME.test(s);
export const isIp = (s) => (typeof s === 'string' && ((IPV4.test(s) && s.split('.').every((n) => Number(n) <= 255)) || (s.includes(':') && IPV6.test(s))));

/** Port seul (« 8080 ») ou plage (« 50000-50100 ») → liste de ports ; une plage doit être croissante. */
export function portRange(spec) {
  if (typeof spec === 'number') return [port(spec)];
  const m = /^\s*(\d{1,5})\s*(?:-\s*(\d{1,5})\s*)?$/.exec(String(spec ?? ''));
  if (!m) throw bad('invalid_port');
  const a = port(m[1]); const b = m[2] === undefined ? a : port(m[2]);
  if (b < a || b - a + 1 > MAX_PORT_BINDINGS) throw bad('invalid_port');
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}
/** Associe plage hôte et plage conteneur (même longueur, ou un seul port conteneur pour un seul port hôte). */
export function pairPorts(hostSpec, containerSpec) {
  const h = portRange(hostSpec); const c = portRange(containerSpec);
  if (h.length !== c.length) throw bad('invalid_port');
  return h.map((hostPort, i) => ({ hostPort, containerPort: c[i] }));
}
export function port(n) { const v = Number(n); if (!Number.isInteger(v) || v < 1 || v > 65535) throw bad('invalid_port'); return v; }

/** Chemin hôte absolu, sans `..`, ni NUL. */
export function isAbsPath(p) { return typeof p === 'string' && p.startsWith('/') && p.length <= 1024 && !p.includes('\0') && !p.split('/').includes('..'); }

/** `roots` : racines autorisées pour les bind mounts (config d'instance), `allowSocket` : montage du socket Docker. */
export function checkMount({ source, target }, { roots = [], allowSocket = false } = {}) {
  if (!isAbsPath(target)) throw bad('invalid_volume');
  const s = String(source ?? '');
  if (!s) throw bad('invalid_volume');
  if (!s.startsWith('/')) { if (!VOLUME_NAME.test(s)) throw bad('invalid_volume'); return { type: 'volume', source: s }; }
  if (!isAbsPath(s)) throw bad('invalid_volume');
  const norm = s.replace(/\/+$/, '') || '/';
  if (DOCKER_SOCKETS.includes(norm)) { if (!allowSocket) throw bad('bind_mount_forbidden'); return { type: 'bind', source: norm }; }
  if (norm === '/' || !roots.some((r) => norm === r || norm.startsWith(`${r}/`))) throw bad('bind_mount_forbidden');
  return { type: 'bind', source: norm };
}

/** Racines de bind autorisées depuis la config d'instance (liste séparée par des virgules, chemins absolus uniquement). */
export function policyOf(cfg = {}) {
  const roots = String(cfg.deployAllowedBindRoots ?? '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter((s) => s && isAbsPath(s) && s !== '/');
  return { roots, allowSocket: cfg.allowDockerSocketMount === true || cfg.allowDockerSocketMount === 'true', allowHostNetwork: cfg.allowHostNetwork === true || cfg.allowHostNetwork === 'true' };
}

export function normLabels(l = {}) {
  if (l === null || typeof l !== 'object' || Array.isArray(l)) throw bad('invalid_input');
  const out = {};
  for (const [k, v] of Object.entries(l)) {
    if (!LABEL_KEY.test(k) || k.startsWith('com.docker.compose.') || typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean' || String(v).length > 1024) throw bad('invalid_input');
    out[k] = String(v);
  }
  return out;
}

/** Spécification d'un conteneur unitaire → structure normalisée (sans secret dans les erreurs). */
export function normContainerSpec(b = {}, policy) {
  if (!isName(b.name)) throw bad('invalid_name');
  const image = str(b.image, 256);
  if (!image || !isImageRef(image)) throw bad('invalid_image');
  const pullPolicy = b.pullPolicy === undefined ? 'always' : b.pullPolicy;
  if (!PULL.includes(pullPolicy)) throw bad();
  const restartPolicy = b.restartPolicy === undefined ? 'unless-stopped' : b.restartPolicy;
  if (!RESTART.includes(restartPolicy)) throw bad();
  const ports = (b.ports ?? []);
  if (!Array.isArray(ports) || ports.length > MAX_PORTS) throw bad('invalid_port');
  const seen = new Set();
  let total = 0;
  const nports = ports.flatMap((p) => {
    const protocol = p?.protocol ?? 'tcp';
    if (!['tcp', 'udp'].includes(protocol)) throw bad('invalid_port');
    const hostIp = p.hostIp === undefined || p.hostIp === '' ? undefined : (isIp(p.hostIp) ? p.hostIp : (() => { throw bad('invalid_port'); })());
    return pairPorts(p.hostPort, p.containerPort).map((pp) => {
      const o = { ...pp, protocol, hostIp };
      const k = `${o.hostIp ?? '*'}|${o.hostPort}/${protocol}`;
      if (seen.has(k)) throw bad('port_conflict');
      if (++total > MAX_PORT_BINDINGS) throw bad('invalid_port');
      seen.add(k); return o;
    });
  });
  const vols = b.volumes ?? [];
  if (!Array.isArray(vols) || vols.length > 50) throw bad('invalid_volume');
  const volumes = vols.map((v) => ({ ...checkMount(v ?? {}, policy), target: v.target, readOnly: v.readOnly === true }));
  const envIn = b.env ?? [];
  if (!Array.isArray(envIn) || envIn.length > 200) throw bad('invalid_env');
  const env = envIn.map((e) => {
    if (typeof e?.key !== 'string' || !ENV_KEY.test(e.key) || typeof e.value !== 'string' || e.value.length > 16384 || e.value.includes('\0')) throw bad('invalid_env');
    return { key: e.key, value: e.value, isSecret: e.isSecret === true || isSensitiveKey(e.key) };
  });
  let networkMode = b.networkMode === undefined || b.networkMode === '' ? undefined : b.networkMode;
  if (networkMode !== undefined && !isName(networkMode)) throw bad('invalid_network');
  if (networkMode === 'host' && !policy.allowHostNetwork) throw bad('host_network_forbidden');
  if (networkMode && /^container:/.test(networkMode)) throw bad('invalid_network');
  const mem = b.memoryLimitMb === undefined || b.memoryLimitMb === null || b.memoryLimitMb === '' ? undefined : Number(b.memoryLimitMb);
  const cpu = b.cpuLimit === undefined || b.cpuLimit === null || b.cpuLimit === '' ? undefined : Number(b.cpuLimit);
  if (mem !== undefined && (!Number.isFinite(mem) || mem < 6 || mem > 1_048_576)) throw bad('invalid_limit');
  if (cpu !== undefined && (!Number.isFinite(cpu) || cpu <= 0 || cpu > 256)) throw bad('invalid_limit');
  return { name: b.name, image, pullPolicy, ports: nports, volumes, env, networkMode, restartPolicy, labels: normLabels(b.labels ?? {}), memoryLimitMb: mem, cpuLimit: cpu, autoStart: b.autoStart !== false };
}

export function normStackName(s) { if (!isStackName(s) || s.length > 63 || /[A-Z.]/.test(s)) throw bad('invalid_stack'); return s; }

/** Variables d'environnement de stack : [{ key, value, isSecret }] ; un secret absent/masqué est complété depuis la base par l'appelant. */
export function normEnvVars(v) {
  if (v === undefined || v === null) return [];
  const list = Array.isArray(v) ? v : (typeof v === 'object' ? Object.entries(v).map(([key, value]) => ({ key, value })) : null);
  if (!list || list.length > 200) throw bad('invalid_env');
  return list.map((e) => {
    if (typeof e?.key !== 'string' || !ENV_KEY.test(e.key) || (e.value !== undefined && (typeof e.value !== 'string' || e.value.length > 16384 || e.value.includes('\0')))) throw bad('invalid_env');
    return { key: e.key, value: e.value, isSecret: e.isSecret === true || isSensitiveKey(e.key) };
  });
}
