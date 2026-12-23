// Fonctions pures : normalisation des objets Docker (conteneurs, images, volumes, réseaux), regroupement Compose, métriques.
export const LBL_PROJECT = 'com.docker.compose.project';
export const LBL_SERVICE = 'com.docker.compose.service';
export const NO_STACK = '';

const clean = (n) => String(n ?? '').replace(/^\//, '');
const round = (v, d = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

export function splitImage(ref = '') {
  const s = String(ref);
  if (/^sha256:/.test(s)) return { image: s.slice(0, 19), tag: null };
  const at = s.indexOf('@'); const base = at >= 0 ? s.slice(0, at) : s;
  const colon = base.lastIndexOf(':');
  return colon > base.lastIndexOf('/') ? { image: base.slice(0, colon), tag: base.slice(colon + 1) } : { image: base, tag: at >= 0 ? null : 'latest' };
}

/** Santé depuis le texte de statut (« Up 3 days (healthy) », « (health: starting) »). */
export function healthFromStatus(status = '') {
  const m = /\((healthy|unhealthy|health: starting)\)/.exec(String(status));
  return !m ? 'none' : m[1] === 'health: starting' ? 'starting' : m[1];
}

export function portsOf(c) {
  const seen = new Set(); const out = [];
  for (const p of c.Ports ?? []) {
    const k = `${p.IP ?? ''}|${p.PublicPort ?? ''}|${p.PrivatePort}|${p.Type}`;
    if (seen.has(k)) continue; seen.add(k);
    out.push({ ip: p.IP ?? null, hostPort: p.PublicPort ?? null, containerPort: p.PrivatePort, proto: p.Type ?? 'tcp' });
  }
  return out;
}

export function networksOf(c) {
  return Object.entries(c.NetworkSettings?.Networks ?? {}).map(([name, n]) => ({ name, ip: n.IPAddress || null, gateway: n.Gateway || null }));
}

/** Entrée de `listContainers` → objet léger. Métriques / santé détaillée ajoutées ensuite (inspect, stats). */
export function containerBrief(c) {
  const labels = c.Labels ?? {};
  const { image, tag } = splitImage(c.Image);
  const id = String(c.Id ?? '');
  return {
    id, shortId: id.slice(0, 12), name: clean(c.Names?.[0]), image, tag, imageId: c.ImageID ?? null,
    state: c.State ?? 'unknown', status: c.Status ?? '', health: healthFromStatus(c.Status), restartCount: 0,
    stack: labels[LBL_PROJECT] || NO_STACK, service: labels[LBL_SERVICE] || null, created: c.Created ? new Date(c.Created * 1000).toISOString() : null,
    ports: portsOf(c), networks: networksOf(c),
    mounts: (c.Mounts ?? []).map((m) => ({ type: m.Type, name: m.Name ?? null, source: m.Source ?? null, destination: m.Destination, rw: m.RW !== false })),
    cpuPct: null, memUsed: null, memLimit: null, memPct: null, netRx: null, netTx: null, blkRead: null, blkWrite: null,
  };
}

/** % CPU (échelle « 100 % = 1 cœur », comme `docker stats`). */
export function cpuPercent(s) {
  const cpu = s?.cpu_stats; const pre = s?.precpu_stats;
  if (!cpu?.cpu_usage || !pre?.cpu_usage) return null;
  const d = cpu.cpu_usage.total_usage - pre.cpu_usage.total_usage;
  const sys = (cpu.system_cpu_usage ?? 0) - (pre.system_cpu_usage ?? 0);
  const n = cpu.online_cpus || cpu.cpu_usage.percpu_usage?.length || 1;
  return sys > 0 && d >= 0 ? round((d / sys) * n * 100) : 0;
}

/** Mémoire utilisée hors cache (comme `docker stats`) vs limite. */
export function memStats(s) {
  const m = s?.memory_stats;
  if (!m || !Number.isFinite(m.usage)) return { used: null, limit: null, pct: null };
  const cache = m.stats?.inactive_file ?? m.stats?.total_inactive_file ?? m.stats?.cache ?? 0;
  const used = Math.max(0, m.usage - cache);
  const limit = Number.isFinite(m.limit) && m.limit > 0 ? m.limit : null;
  return { used, limit, pct: limit ? round((used / limit) * 100) : null };
}

export function netIo(s) {
  const n = Object.values(s?.networks ?? {});
  return n.length ? { rx: n.reduce((a, x) => a + (x.rx_bytes ?? 0), 0), tx: n.reduce((a, x) => a + (x.tx_bytes ?? 0), 0) } : { rx: null, tx: null };
}

export function blkIo(s) {
  const rows = s?.blkio_stats?.io_service_bytes_recursive;
  if (!Array.isArray(rows)) return { read: null, write: null };
  const sum = (op) => rows.filter((r) => String(r.op).toLowerCase() === op).reduce((a, r) => a + (r.value ?? 0), 0);
  return { read: sum('read'), write: sum('write') };
}

export function applyStats(brief, s) {
  const m = memStats(s); const n = netIo(s); const b = blkIo(s);
  Object.assign(brief, { cpuPct: cpuPercent(s), memUsed: m.used, memLimit: m.limit, memPct: m.pct, netRx: n.rx, netTx: n.tx, blkRead: b.read, blkWrite: b.write });
  return brief;
}

/** Détails d'un `inspect` utiles à la supervision : santé réelle, compteur de redémarrages, politique. */
export function applyInspect(brief, i) {
  const h = i?.State?.Health?.Status;
  if (h) brief.health = h === 'healthy' || h === 'unhealthy' || h === 'starting' ? h : 'none';
  brief.restartCount = Number(i?.RestartCount ?? 0) || 0;
  brief.restartPolicy = i?.HostConfig?.RestartPolicy?.Name || 'no';
  brief.startedAt = i?.State?.StartedAt && !i.State.StartedAt.startsWith('0001') ? i.State.StartedAt : null;
  return brief;
}

export const isRunning = (c) => c.state === 'running' || c.state === 'restarting' || c.state === 'paused';

/** Regroupe par projet Compose. Les conteneurs hors Compose sont dans la stack `''` (listée en dernier). */
export function groupStacks(containers) {
  const map = new Map();
  for (const c of containers) {
    const g = map.get(c.stack) ?? { name: c.stack, total: 0, running: 0, stopped: 0, unhealthy: 0, containerIds: [], services: new Set() };
    g.total++; g.containerIds.push(c.id);
    if (c.state === 'running') g.running++; else if (c.state === 'exited' || c.state === 'dead' || c.state === 'created') g.stopped++;
    if (c.health === 'unhealthy') g.unhealthy++;
    if (c.service) g.services.add(c.service);
    map.set(c.stack, g);
  }
  return [...map.values()].map((g) => ({ ...g, services: [...g.services].sort() }))
    .sort((a, b) => (a.name === NO_STACK) - (b.name === NO_STACK) || a.name.localeCompare(b.name));
}

export function countStates(containers) {
  const c = { total: containers.length, running: 0, exited: 0, paused: 0, restarting: 0, dead: 0, created: 0, unhealthy: 0 };
  for (const x of containers) { if (x.state in c) c[x.state]++; if (x.health === 'unhealthy') c.unhealthy++; }
  return c;
}

export const imageBrief = (img, usedIds) => {
  const tags = (img.RepoTags ?? []).filter((t) => t && t !== '<none>:<none>');
  return {
    id: img.Id, shortId: String(img.Id).replace(/^sha256:/, '').slice(0, 12), tags, size: img.Size ?? 0,
    created: img.Created ? new Date(img.Created * 1000).toISOString() : null,
    dangling: tags.length === 0, unused: !usedIds.has(img.Id), containers: usedIds.get?.(img.Id) ?? 0,
  };
};
export const volumeBrief = (v, usedNames) => ({ name: v.Name, driver: v.Driver, mountpoint: v.Mountpoint ?? null, scope: v.Scope ?? 'local', createdAt: v.CreatedAt ?? null, unused: !usedNames.has(v.Name), labels: Object.keys(v.Labels ?? {}).length });
export const networkBrief = (n) => ({
  id: n.Id, shortId: String(n.Id).slice(0, 12), name: n.Name, driver: n.Driver, scope: n.Scope, internal: !!n.Internal,
  subnets: (n.IPAM?.Config ?? []).map((c) => c.Subnet).filter(Boolean), builtin: ['bridge', 'host', 'none'].includes(n.Name),
});
