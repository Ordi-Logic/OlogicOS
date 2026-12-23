// Validation et listes blanches : tout ce qui atteint un shell distant passe par ici.
export const MASK = '********';
export const RUNTIMES = ['native', 'docker'];
export const NODE_VERSIONS = ['24', '22'];
export const DEFAULT_BASE = '/srv/ologicos-apps';
export const DEFAULT_PORTS = '3000-3019:3000-3019';
export const FIRST_PORT = 3000;
export const MAX_ZIP_BYTES = 100 * 1024 * 1024;

export class PmError extends Error {
  constructor(code, detail) { super(code); this.name = 'PmError'; this.code = code; if (detail) this.detail = detail; }
}
const bad = (code = 'invalid_input', detail) => { throw new PmError(code, detail); };

const APP = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const PROC = /^[A-Za-z0-9_][A-Za-z0-9._@:/ -]{0,79}$/;
const SCRIPT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const RELEASE = /^\d{8}-\d{6}-[a-f0-9]{4}$/;
const CONTAINER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

export const appName = (v) => (typeof v === 'string' && APP.test(v) ? v : bad('invalid_app'));
export const procName = (v) => (typeof v === 'string' && PROC.test(v) && v !== 'all' ? v : bad('invalid_process'));
export const scriptName = (v) => (typeof v === 'string' && SCRIPT.test(v) ? v : bad('invalid_script'));
export const releaseId = (v) => (typeof v === 'string' && RELEASE.test(v) ? v : bad('invalid_release'));
export const envKey = (v) => (typeof v === 'string' && ENV_KEY.test(v) ? v : bad('invalid_env_key'));

/** Chemin relatif à l'intérieur d'un projet : ni absolu, ni `..`, caractères simples. */
export function relPath(v, code = 'invalid_path') {
  if (typeof v !== 'string' || !v || v.length > 200 || !/^[A-Za-z0-9_.@/-]+$/.test(v) || v.startsWith('/') || v.startsWith('-')) bad(code);
  const parts = v.replace(/^\.\//, '').replace(/\/+$/, '').split('/');
  if (parts.some((p) => !p || p === '..' || p === '.')) bad(code);
  return parts.join('/');
}
const PERSIST_FORBIDDEN = new Set(['.env', 'node_modules', 'package.json', 'package-lock.json']);
export function persistentDirs(v = []) {
  if (!Array.isArray(v) || v.length > 10) bad('invalid_persistent');
  const list = [...new Set(v.map((p) => relPath(p, 'invalid_persistent')))];
  if (list.some((p) => PERSIST_FORBIDDEN.has(p.split('/')[0]) || list.some((o) => o !== p && p.startsWith(`${o}/`)))) bad('invalid_persistent');
  return list;
}

export function baseDir(v) {
  const p = String(v || DEFAULT_BASE).replace(/\/+$/, '');
  if (!/^\/[A-Za-z0-9_./-]{2,200}$/.test(p) || p.split('/').some((s) => s === '..' || s === '.') || p.split('/').filter(Boolean).length < 2) bad('invalid_base_dir');
  return p;
}

/** `3000:3000`, `80:8080/tcp` ou plage `3000-3019:3000-3019` ; rendu en couples unitaires. */
export function publishedPorts(v) {
  const list = String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean).flatMap((s) => {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?:(\d{1,5})(?:-(\d{1,5}))?(\/(?:tcp|udp))?$/.exec(s);
    if (!m) bad('invalid_port');
    const [host, hostEnd = host, inner, innerEnd = inner] = [m[1], m[2], m[3], m[4]].map((n) => (n === undefined ? undefined : Number(n)));
    const size = hostEnd - host + 1;
    if (size < 1 || size > 100 || innerEnd - inner + 1 !== size || [host, hostEnd, inner, innerEnd].some((n) => n < 1 || n > 65535)) bad('invalid_port');
    return Array.from({ length: size }, (_, i) => `${host + i}:${inner + i}${m[5] ?? ''}`);
  });
  if (list.length > 100) bad('invalid_port');
  return list;
}

/** Port joignable sur la machine pour un projet écoutant sur `port` ; `null` si le conteneur ne le publie pas. */
export function hostPortOf(cfg, port) {
  if (cfg.runtime !== 'docker' || cfg.networkMode === 'host') return port;
  const found = cfg.publishedPorts.map((p) => p.split(/[:/]/)).find(([, inner, proto]) => Number(inner) === port && proto !== 'udp');
  return found ? Number(found[0]) : null;
}

/** Configuration d'instance normalisée. La machine est désignée par référence : aucun identifiant ici. */
export function normConfig(c = {}) {
  const hostKind = c.hostKind === 'docker' ? 'docker' : 'ssh';
  const hostRef = String(c.hostRef ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(hostRef)) bad('invalid_target');
  const runtime = hostKind === 'docker' ? 'docker' : (c.runtime ?? 'native');
  if (!RUNTIMES.includes(runtime)) bad();
  const nodeVersion = String(c.nodeVersion ?? NODE_VERSIONS[0]);
  if (!NODE_VERSIONS.includes(nodeVersion)) bad();
  const containerName = String(c.containerName || 'ologicos-pm2');
  if (!CONTAINER.test(containerName)) bad('invalid_container');
  const networkMode = c.networkMode === 'host' ? 'host' : 'bridge';
  return {
    runtime, hostKind, hostRef, baseDir: baseDir(c.baseDir), nodeVersion, containerName, networkMode,
    publishedPorts: networkMode === 'host' ? [] : publishedPorts(c.publishedPorts || DEFAULT_PORTS),
    pollingIntervalSec: Math.min(3600, Math.max(15, Number(c.pollingIntervalSec) || 60)),
  };
}
