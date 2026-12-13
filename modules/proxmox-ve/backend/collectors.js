// Normalisation pure des réponses Proxmox VE (testable sans réseau).
const round1 = (n) => Math.round(n * 10) / 10;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const pctOf = (used, total) => (total > 0 && used !== null ? round1((used / total) * 100) : null);
const iso = (sec) => (Number(sec) > 0 ? new Date(Number(sec) * 1000).toISOString() : null);
const list = (s) => (typeof s === 'string' && s ? s.split(/[;,]/).map((x) => x.trim()).filter(Boolean) : []);
const arr = (v) => (Array.isArray(v) ? v : []);

export const GUEST_STATUS = new Set(['running', 'stopped', 'paused']);
export const WATCHED_SERVICES = ['pveproxy', 'pvedaemon', 'pvestatd', 'pve-cluster', 'corosync'];

/** /cluster/resources → { nodes, guests, storages } */
export function normResources(rows) {
  const nodes = []; const guests = []; const storages = new Map();
  for (const r of arr(rows)) {
    if (r.type === 'node') {
      const mem = num(r.mem); const maxmem = num(r.maxmem);
      nodes.push({
        name: String(r.node), status: r.status === 'online' ? 'online' : r.status === 'offline' ? 'offline' : 'unknown',
        cpuPct: r.cpu === undefined || r.cpu === null ? null : round1(Number(r.cpu) * 100), cpus: num(r.maxcpu),
        memB: mem, maxMemB: maxmem, memPct: pctOf(mem, maxmem), uptimeSec: num(r.uptime), diskB: num(r.disk), maxDiskB: num(r.maxdisk),
      });
    } else if (r.type === 'qemu' || r.type === 'lxc') {
      const mem = num(r.mem); const maxmem = num(r.maxmem);
      guests.push({
        id: String(r.id), vmid: num(r.vmid), name: r.name ? String(r.name) : `${r.type}/${r.vmid}`, node: String(r.node), type: r.type,
        status: GUEST_STATUS.has(r.status) ? r.status : 'unknown', template: Number(r.template) === 1, lock: r.lock ? String(r.lock) : null,
        cpuPct: r.cpu === undefined || r.cpu === null ? null : round1(Number(r.cpu) * 100), cpus: num(r.maxcpu),
        memB: mem, maxMemB: maxmem, memPct: pctOf(mem, maxmem), diskB: num(r.disk), maxDiskB: num(r.maxdisk),
        uptimeSec: num(r.uptime), tags: list(r.tags), netInB: num(r.netin), netOutB: num(r.netout),
      });
    } else if (r.type === 'storage') {
      const used = num(r.disk); const total = num(r.maxdisk); const shared = Number(r.shared) === 1;
      const name = String(r.storage); const id = shared ? name : `${name}@${r.node}`;
      const prev = storages.get(id);
      if (prev) { prev.nodes.push(String(r.node)); continue; } // stockage partagé : une seule entrée
      storages.set(id, {
        id, name, node: shared ? null : String(r.node), nodes: [String(r.node)], type: r.plugintype ? String(r.plugintype) : null, content: list(r.content),
        status: r.status === 'available' ? 'available' : 'unavailable', shared, usedB: used, totalB: total, pct: pctOf(used, total),
      });
    }
  }
  return { nodes, guests, storages: [...storages.values()] };
}

/** /nodes/{n}/status */
export function normNodeStatus(s) {
  if (!s || typeof s !== 'object') return null;
  const ver = /pve-manager\/([^/\s]+)/.exec(String(s.pveversion ?? ''));
  return {
    loadavg: arr(s.loadavg).map(num).filter((x) => x !== null),
    swap: s.swap ? { usedB: num(s.swap.used), totalB: num(s.swap.total), pct: pctOf(num(s.swap.used), num(s.swap.total)) } : null,
    rootfs: s.rootfs ? { usedB: num(s.rootfs.used), totalB: num(s.rootfs.total), pct: pctOf(num(s.rootfs.used), num(s.rootfs.total)) } : null,
    pveVersion: ver ? ver[1] : null, kernel: s.kversion ? String(s.kversion).split(' ').slice(0, 2).join(' ') : null,
  };
}

/** /nodes/{n}/services → uniquement les services PVE surveillés */
export function normServices(rows) {
  return arr(rows).filter((s) => WATCHED_SERVICES.includes(s.service)).map((s) => ({ name: String(s.service), running: s.state === 'running', state: String(s.state ?? 'unknown') }));
}

/** /cluster/status → quorum + nœuds membres */
export function normCluster(rows) {
  const c = arr(rows).find((r) => r.type === 'cluster');
  return { clustered: !!c, name: c?.name ? String(c.name) : null, quorate: c ? Number(c.quorate) === 1 : true };
}

/** /cluster/tasks → 20 dernières, plus récentes d'abord */
export function normTasks(rows, limit = 20) {
  return arr(rows).map((t) => {
    const running = !t.endtime;
    const status = running ? 'running' : String(t.status ?? '').slice(0, 200) || 'unknown';
    return {
      upid: String(t.upid), node: String(t.node), type: String(t.type ?? ''), vmid: t.id && /^\d+$/.test(String(t.id)) ? Number(t.id) : null,
      user: t.user ? String(t.user) : null, status, ok: !running && status === 'OK', running,
      startedAt: iso(t.starttime), endedAt: iso(t.endtime), _start: Number(t.starttime) || 0, _end: Number(t.endtime) || 0,
    };
  }).sort((a, b) => b._start - a._start).slice(0, limit).map(({ _start, _end, ...t }) => ({ ...t, endedAtSec: _end || null }));
}

/** /nodes/{n}/snapshot */
export function normSnapshots(rows) {
  return arr(rows).filter((s) => s.name !== 'current').map((s) => ({
    name: String(s.name), description: s.description ? String(s.description) : '', createdAt: iso(s.snaptime), vmstate: Number(s.vmstate) === 1, parent: s.parent ? String(s.parent) : null,
  })).sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
}

/** /…/config : liste blanche en sortie aussi (cipassword & co. ne sortent jamais). */
export function normConfig(type, c) {
  const o = c && typeof c === 'object' ? c : {};
  return {
    name: o.name ?? o.hostname ?? null, cores: num(o.cores), sockets: num(o.sockets), memory: num(o.memory), ...(type === 'lxc' ? { swap: num(o.swap) } : {}),
    onboot: Number(o.onboot) === 1, tags: list(o.tags), description: typeof o.description === 'string' ? o.description : '', ostype: o.ostype ? String(o.ostype) : null,
  };
}

/** /nodes/{n}/storage?content=backup */
export function normBackupStorages(rows) {
  return arr(rows).filter((s) => Number(s.active) !== 0 && Number(s.enabled) !== 0).map((s) => ({ storage: String(s.storage), type: s.type ? String(s.type) : null, availB: num(s.avail), totalB: num(s.total) }));
}
