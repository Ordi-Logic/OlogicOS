// Interpréteur Compose natif (sous-ensemble documenté) : YAML → plan de déploiement. Fonction pure, sans E/S.
// Pris en charge : image, container_name, command, entrypoint, environment, ports, volumes, networks, restart, depends_on, labels,
// healthcheck, mem_limit, cpus, deploy.resources.limits, user, working_dir, hostname, cap_drop, cap_add (liste restreinte), tty, stdin_open, extra_hosts.
// Refusés : build, privileged, devices, pid/ipc/userns/uts, network_mode host (sauf politique), env_file, secrets/configs, extends.
import { parse } from 'yaml';
import { DmError, isImageRef } from './validate.js';
import { MAX_PORTS, MAX_PORT_BINDINGS, pairPorts, MAX_SERVICES, MAX_YAML, FORBIDDEN_CAPS, checkMount, isIp, isName, normLabels, normStackName } from './deploy-validate.js';

const REFUSED = ['build', 'privileged', 'devices', 'pid', 'ipc', 'userns_mode', 'uts', 'env_file', 'secrets', 'configs', 'extends', 'cgroup_parent', 'security_opt', 'sysctls', 'volumes_from', 'links', 'external_links'];
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const bad = (code, detail) => new DmError(code, detail ? { detail } : undefined);

/** `${VAR}`, `${VAR:-déf}`, `${VAR-déf}`, `${VAR:?msg}`, `$$` → `$`. Appliqué aux valeurs (jamais au YAML brut : pas d'injection de structure). */
export function interpolate(s, vars) {
  return s.replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?])([^}]*))?\}/g, (m, name, op, arg) => {
    if (m === '$$') return '$';
    const v = vars[name];
    const unset = v === undefined || (op?.startsWith(':') && v === '');
    if (!unset) return v;
    if (op?.endsWith('-')) return arg ?? '';
    if (op?.endsWith('?')) throw bad('missing_variable', name);
    return '';
  });
}
const walk = (o, vars) => (typeof o === 'string' ? interpolate(o, vars) : Array.isArray(o) ? o.map((x) => walk(x, vars)) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, walk(v, vars)])) : o);

const asList = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const dur = (v) => { if (v === undefined) return undefined; if (typeof v === 'number') return Math.round(v * 1e9); const m = /^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+)s)?(?:(\d+)ms)?$/.exec(String(v)); if (!m || !String(v)) throw bad('invalid_compose', 'duration'); return (((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1e3 + (+m[4] || 0)) * 1e6; };

/** "8080:80", "50000-50100:50000-50100", "127.0.0.1:8080:80/udp", "80" (sans publication) ou forme longue. Retourne une liste (plages dépliées). */
function parsePort(p) {
  if (typeof p === 'object' && p) {
    const proto = p.protocol ?? 'tcp'; if (!['tcp', 'udp'].includes(proto)) throw bad('invalid_port');
    return p.published === undefined ? null : pairPorts(p.published, p.target).map((pp) => ({ ...pp, protocol: proto, hostIp: p.host_ip && isIp(p.host_ip) ? p.host_ip : undefined }));
  }
  const m = /^(?:(?:(\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:]+\]):)?(\d{1,5}(?:-\d{1,5})?):)?(\d{1,5}(?:-\d{1,5})?)(?:\/(tcp|udp))?$/.exec(String(p));
  if (!m) throw bad('invalid_port');
  if (m[2] === undefined) return null; // port exposé sans publication
  const hostIp = m[1]?.replace(/^\[|\]$/g, '');
  if (hostIp && !isIp(hostIp)) throw bad('invalid_port');
  return pairPorts(m[2], m[3]).map((pp) => ({ ...pp, protocol: m[4] ?? 'tcp', hostIp }));
}

function parseVolume(v, policy) {
  let source; let target; let ro = false;
  if (typeof v === 'object' && v) { source = v.source; target = v.target; ro = v.read_only === true; if (v.type === 'tmpfs') throw bad('invalid_volume'); }
  else { const parts = String(v).split(':'); if (parts.length < 2 || parts.length > 3) throw bad('invalid_volume'); [source, target] = parts; ro = (parts[2] ?? '').split(',').includes('ro'); }
  return { ...checkMount({ source, target }, policy), target, readOnly: ro };
}

function envOf(e) {
  const out = {};
  if (Array.isArray(e)) for (const s of e) { const x = String(s); const i = x.indexOf('='); out[i < 0 ? x : x.slice(0, i)] = i < 0 ? '' : x.slice(i + 1); }
  else if (e && typeof e === 'object') for (const [k, v] of Object.entries(e)) out[k] = v === null || v === undefined ? '' : String(v);
  else if (e !== undefined) throw bad('invalid_compose', 'environment');
  for (const [k, v] of Object.entries(out)) if (!ENV_KEY.test(k) || v.length > 16384 || v.includes('\0')) throw bad('invalid_env');
  return out;
}

/**
 * @param {string} yamlText
 * @param {Record<string,string>} vars  variables d'interpolation (.env)
 * @returns {{ project, services: object[], networks: object[], volumes: object[], warnings: string[] }}
 */
export function parseCompose(yamlText, { stackName, vars = {}, policy = { roots: [], allowSocket: false, allowHostNetwork: false } } = {}) {
  const project = normStackName(stackName);
  if (typeof yamlText !== 'string' || !yamlText.trim() || yamlText.length > MAX_YAML || yamlText.includes('\0')) throw bad('invalid_compose');
  let doc;
  try { doc = parse(yamlText, { maxAliasCount: 20, schema: 'core', strict: true, uniqueKeys: true }); } catch (e) { throw bad('yaml_syntax', { line: e.linePos?.[0]?.line ?? null }); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw bad('invalid_compose');
  if (!doc.services || typeof doc.services !== 'object' || Array.isArray(doc.services)) throw bad('missing_services');
  const names = Object.keys(doc.services);
  if (!names.length || names.length > MAX_SERVICES) throw bad('invalid_compose');
  const warnings = [];
  const root = walk({ services: doc.services, networks: doc.networks ?? {}, volumes: doc.volumes ?? {} }, vars);

  const declNets = root.networks ?? {}; const declVols = root.volumes ?? {};
  const netName = (n) => { if (n === 'default') return `${project}_default`; const d = declNets[n]; if (d?.external) return String(d.name ?? n); return String(d?.name ?? `${project}_${n}`); };
  const usedNets = new Map(); const usedVols = new Map();

  const services = names.map((name) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(name)) throw bad('invalid_compose', 'service');
    const s = root.services[name];
    if (!s || typeof s !== 'object') throw bad('invalid_compose', name);
    for (const k of REFUSED) if (s[k] !== undefined && s[k] !== false && !(Array.isArray(s[k]) && !s[k].length)) throw bad('unsupported_feature', `${name}.${k}`);
    if (typeof s.image !== 'string' || !isImageRef(s.image)) throw bad('invalid_image', name);
    if (s.container_name !== undefined && !isName(s.container_name)) throw bad('invalid_name', name);
    let networkMode;
    if (s.network_mode !== undefined) {
      if (s.network_mode === 'host') { if (!policy.allowHostNetwork) throw bad('host_network_forbidden', name); networkMode = 'host'; }
      else if (['bridge', 'none'].includes(s.network_mode)) networkMode = s.network_mode; else throw bad('unsupported_feature', `${name}.network_mode`);
    }
    const caps = asList(s.cap_add).map(String);
    for (const c of caps) if (FORBIDDEN_CAPS.has(c.toUpperCase().replace(/^CAP_/, ''))) throw bad('capability_forbidden', `${name}:${c}`);
    const ports = asList(s.ports).map(parsePort).filter(Boolean).flat();
    if (asList(s.ports).length > MAX_PORTS || ports.length > MAX_PORT_BINDINGS) throw bad('invalid_port', name);
    const volumes = asList(s.volumes).map((v) => parseVolume(v, policy));
    for (const v of volumes) if (v.type === 'volume') { const d = declVols[v.source]; usedVols.set(v.source, d?.external ? String(d.name ?? v.source) : String(d?.name ?? `${project}_${v.source}`)); }
    const nets = networkMode ? [] : (s.networks === undefined ? ['default'] : Array.isArray(s.networks) ? s.networks.map(String) : Object.keys(s.networks ?? {}));
    for (const n of nets) { if (n !== 'default' && !(n in declNets)) throw bad('invalid_compose', `network:${n}`); usedNets.set(n, netName(n)); }
    const deps = Array.isArray(s.depends_on) ? s.depends_on.map(String) : Object.keys(s.depends_on ?? {});
    for (const d of deps) if (!names.includes(d)) throw bad('invalid_compose', `depends_on:${d}`);
    const hc = s.healthcheck;
    const restart = s.restart === undefined ? 'no' : String(s.restart);
    if (!/^(no|always|unless-stopped|on-failure(:\d{1,3})?)$/.test(restart)) throw bad('invalid_compose', `${name}.restart`);
    const lim = s.deploy?.resources?.limits ?? {};
    const memRaw = s.mem_limit ?? lim.memory; const cpuRaw = s.cpus ?? lim.cpus;
    return {
      name, image: s.image, containerName: s.container_name ?? `${project}-${name}-1`, networkMode, networks: nets.map((n) => ({ alias: n, name: netName(n) })), dependsOn: deps,
      command: s.command === undefined ? undefined : (Array.isArray(s.command) ? s.command.map(String) : String(s.command).split(/\s+/).filter(Boolean)),
      entrypoint: s.entrypoint === undefined ? undefined : (Array.isArray(s.entrypoint) ? s.entrypoint.map(String) : String(s.entrypoint).split(/\s+/).filter(Boolean)),
      env: envOf(s.environment), ports, volumes, restart, labels: normLabels(s.labels && !Array.isArray(s.labels) ? s.labels : Object.fromEntries(asList(s.labels).map((l) => String(l).split(/=(.*)/s).slice(0, 2)))),
      healthcheck: hc && !hc.disable ? { Test: Array.isArray(hc.test) ? hc.test.map(String) : ['CMD-SHELL', String(hc.test ?? '')], Interval: dur(hc.interval), Timeout: dur(hc.timeout), Retries: hc.retries, StartPeriod: dur(hc.start_period) } : undefined,
      memoryBytes: memRaw === undefined ? undefined : parseBytes(memRaw), cpus: cpuRaw === undefined ? undefined : Number(cpuRaw),
      user: s.user === undefined ? undefined : String(s.user), workingDir: s.working_dir, hostname: s.hostname, capAdd: caps, capDrop: asList(s.cap_drop).map(String),
      tty: s.tty === true, stdinOpen: s.stdin_open === true, extraHosts: asList(s.extra_hosts).map(String),
      deploy: { mode: s.deploy?.mode === 'global' ? 'global' : 'replicated', replicas: s.deploy?.replicas, constraints: asList(s.deploy?.placement?.constraints).map(String) }, // utilisé par le déploiement Swarm
    };
  });
  if (services.some((s) => s.cpus !== undefined && (!Number.isFinite(s.cpus) || s.cpus <= 0 || s.cpus > 256))) throw bad('invalid_limit');
  // ordre topologique (cycle = erreur)
  const ordered = []; const state = new Map();
  const visit = (s) => { if (state.get(s.name) === 2) return; if (state.get(s.name) === 1) throw bad('invalid_compose', 'depends_on-cycle'); state.set(s.name, 1); for (const d of s.dependsOn) visit(services.find((x) => x.name === d)); state.set(s.name, 2); ordered.push(s); };
  services.forEach(visit);
  return {
    project, services: ordered, warnings,
    networks: [...usedNets].map(([key, name]) => ({ key, name, external: key !== 'default' && declNets[key]?.external === true })),
    volumes: [...usedVols].map(([key, name]) => ({ key, name, external: declVols[key]?.external === true })),
  };
}

export function parseBytes(v) {
  if (typeof v === 'number') return Math.round(v);
  const m = /^(\d+(?:\.\d+)?)\s*([kmg]?)b?$/i.exec(String(v));
  if (!m) throw bad('invalid_limit');
  return Math.round(Number(m[1]) * { '': 1, k: 1024, m: 1048576, g: 1073741824 }[m[2].toLowerCase()]);
}
