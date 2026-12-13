// Normalisation pure des réponses TrueNAS (Core 13 / SCALE) : aucune E/S ici, tout est testable.
export const HIGH_TEMP_C = 50;
export const TEMP_RECOVER_C = 47;

const num = (v) => { const n = typeof v === 'string' ? Number(v) : v; return Number.isFinite(n) ? n : null; };
const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : null);
/** Propriété ZFS : `{ parsed, rawvalue, value }` (objet) ou valeur simple. */
export const pv = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? (x.parsed ?? x.rawvalue ?? x.value ?? null) : (x ?? null));
const pvNum = (x) => { const v = pv(x); return v && typeof v === 'object' ? null : num(v); };
const pct = (a, b) => (a !== null && b ? Math.round((a / b) * 1000) / 10 : null);

/** Core : `TrueNAS-13.0-U6` ; SCALE : `TrueNAS-SCALE-24.04…` ou (25.x) `TrueNAS-25.04…`. */
export const flavorOf = (version) => (/CORE|FreeNAS|^TrueNAS-1[0-3]\./i.test(String(version ?? '')) ? 'core' : 'scale');

export function normSystem(i = {}) {
  const load = Array.isArray(i.loadavg) ? i.loadavg.map(num) : [];
  return {
    version: str(i.version, 80), flavor: flavorOf(i.version), hostname: str(i.hostname, 253), cpuModel: str(i.model, 120),
    cores: num(i.cores), physicalCores: num(i.physical_cores), ramTotal: num(i.physmem),
    uptimeSec: num(i.uptime_seconds) ?? null, load1: load[0] ?? null, load5: load[1] ?? null, load15: load[2] ?? null,
  };
}

/** Disques d'un VDEV (récursif : mirror → disk). */
function vdevDisks(v) {
  if (!v) return [];
  if (Array.isArray(v.children) && v.children.length) return v.children.flatMap(vdevDisks);
  const n = v.disk ?? v.device ?? (v.path ? String(v.path).split('/').pop() : null);
  return n ? [String(n)] : [];
}
const groupSummary = (list) => (Array.isArray(list) ? list.map((v) => ({ type: str(v.type, 20) ?? 'DISK', status: str(v.status, 20), disks: vdevDisks(v) })) : []);

export function normScan(s) {
  if (!s || typeof s !== 'object') return null;
  const end = pv(s.end_time); const start = pv(s.start_time);
  const date = (d) => { const v = d?.$date ?? d; const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
  return { function: str(s.function, 20), state: str(s.state, 20), percentage: num(s.percentage), errors: num(s.errors) ?? 0, start: date(start), end: date(end) };
}

export function normPool(p) {
  const size = num(p.size); const allocated = num(p.allocated); const free = num(p.free) ?? (size !== null && allocated !== null ? size - allocated : null);
  const t = p.topology ?? {};
  return {
    id: num(p.id), name: str(p.name, 128), status: str(p.status, 20) ?? 'UNKNOWN', healthy: p.healthy !== false,
    size, allocated, free, pct: pct(allocated, size), fragmentation: num(p.fragmentation),
    topology: { data: groupSummary(t.data), cache: groupSummary(t.cache), log: groupSummary(t.log), spare: groupSummary(t.spare), special: groupSummary(t.special), dedup: groupSummary(t.dedup) },
    scan: normScan(p.scan),
  };
}

const diskType = (d) => {
  const name = String(d.name ?? d.devname ?? '');
  if (/^nvme/i.test(name) || /nvme/i.test(String(d.bus ?? ''))) return 'NVMe';
  const t = String(d.type ?? '').toUpperCase();
  if (t === 'SSD' || t === 'HDD') return t;
  const rr = num(d.rotationrate);
  return rr === 0 ? 'SSD' : 'HDD';
};

/** `temps` : { sda: 34 } ; `smart` : Map<nom, 'PASSED'|'FAILED'|null> ; `poolOf` : Map<nom disque, pool>. */
export function normDisks(disks, temps, smart, poolOf) {
  return disks.slice(0, 500).map((d) => {
    const name = str(d.name ?? d.devname, 64);
    return {
      name, model: str(d.model, 80), serial: str(d.serial, 64), size: num(d.size), type: diskType(d),
      tempC: num(temps?.[name]), pool: str(d.pool, 128) ?? poolOf.get(name) ?? null, smart: smart?.get(name) ?? null,
    };
  }).filter((d) => d.name);
}

export function normSmart(results) {
  const m = new Map();
  if (!Array.isArray(results)) return m;
  for (const r of results) {
    const tests = Array.isArray(r.tests) ? r.tests : [];
    const last = tests[0];
    if (!r.disk || !last) continue;
    const s = String(last.status ?? '').toUpperCase();
    m.set(String(r.disk), s === 'SUCCESS' ? 'PASSED' : s === 'FAILED' ? 'FAILED' : null);
  }
  return m;
}

export const normServices = (list) => (Array.isArray(list) ? list : []).slice(0, 80).map((s) => ({
  id: num(s.id), name: str(s.service, 40), enabled: s.enable === true, state: str(s.state, 20) ?? 'STOPPED',
})).filter((s) => s.name);

export const normSmb = (l) => (Array.isArray(l) ? l : []).slice(0, 300).map((s) => ({ id: num(s.id), name: str(s.name, 80), path: str(s.path, 300), enabled: s.enabled !== false, comment: str(s.comment, 120) }));
export const normNfs = (l) => (Array.isArray(l) ? l : []).slice(0, 300).map((s) => ({ id: num(s.id), path: str(s.path ?? (Array.isArray(s.paths) ? s.paths[0] : null), 300), enabled: s.enabled !== false, comment: str(s.comment, 120) }));

const dateOf = (d) => { const v = d?.$date ?? d; const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

/** Tâches de réplication (state.state) ou Cloud Sync (job.state). États : SUCCESS | FAILED | RUNNING | ... */
export function normTasks(list, kind) {
  return (Array.isArray(list) ? list : []).slice(0, 200).map((t) => {
    const st = kind === 'replication' ? t.state : t.job;
    const state = String(st?.state ?? 'PENDING').toUpperCase();
    const finished = kind === 'replication' ? st?.datetime : (t.job?.time_finished ?? t.job?.time_started);
    return {
      kind, id: num(t.id), name: str(t.name ?? t.description ?? `#${t.id}`, 120), enabled: t.enabled !== false,
      state: ['SUCCESS', 'FAILED', 'RUNNING', 'WAITING', 'PENDING', 'ABORTED', 'HOLD', 'ERROR'].includes(state) ? state : 'PENDING',
      lastRun: dateOf(finished), error: str(st?.error ?? t.job?.error, 200),
    };
  });
}

export const levelGroup = (lvl) => {
  const l = String(lvl ?? 'INFO').toUpperCase();
  return ['CRITICAL', 'ALERT', 'EMERGENCY'].includes(l) ? 'critical' : ['WARNING', 'ERROR'].includes(l) ? 'warning' : 'info';
};
export const normAlerts = (list) => (Array.isArray(list) ? list : []).slice(0, 300).map((a) => ({
  id: str(a.uuid ?? a.id, 64), level: levelGroup(a.level), rawLevel: str(a.level, 20), message: str(a.formatted ?? a.text, 500) ?? '',
  klass: str(a.klass, 80), source: str(a.source, 80), dismissed: a.dismissed === true, datetime: dateOf(a.datetime),
})).filter((a) => a.id);

/** Dataset ZFS (propriétés `{parsed}` ou simples). Aplati récursivement si `children` est présent. */
export function normDatasets(list) {
  const out = new Map();
  const walk = (d) => {
    if (!d || typeof d !== 'object') return;
    const id = str(d.id ?? d.name, 255);
    if (id && !out.has(id)) {
      const used = pvNum(d.used); const avail = pvNum(d.available);
      out.set(id, {
        id, name: id, pool: str(d.pool, 128) ?? id.split('/')[0], type: String(d.type ?? 'FILESYSTEM').toUpperCase() === 'VOLUME' ? 'VOLUME' : 'FILESYSTEM',
        used, available: avail, quota: pvNum(d.quota) || null, compression: str(String(pv(d.compression) ?? ''), 20) || null,
        compressRatio: (() => { const r = pv(d.compressratio); const n = num(typeof r === 'string' ? r.replace(/x$/i, '') : r); return n; })(),
      });
    }
    if (Array.isArray(d.children)) d.children.forEach(walk);
  };
  (Array.isArray(list) ? list : []).forEach(walk);
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 2000);
}

export function normSnapshots(list) {
  return (Array.isArray(list) ? list : []).map((s) => {
    const id = str(s.id ?? s.name, 400) ?? '';
    const at = id.indexOf('@');
    const creation = pv(s.properties?.creation);
    return {
      id, dataset: str(s.dataset, 255) ?? (at > 0 ? id.slice(0, at) : null), name: str(s.snapshot_name, 200) ?? (at > 0 ? id.slice(at + 1) : id),
      created: dateOf(creation), used: pvNum(s.properties?.used), referenced: pvNum(s.properties?.referenced),
    };
  }).filter((s) => s.id && s.dataset);
}

/** Reporting (best-effort) : { used, arc } en octets. Le format varie selon la version → `null` si illisible. */
export function normMemory(report) {
  const out = { used: null, arc: null };
  if (!Array.isArray(report)) return out;
  const last = (g) => {
    const rows = Array.isArray(g.data) ? g.data : [];
    for (let i = rows.length - 1; i >= 0; i--) if (Array.isArray(rows[i]) && rows[i].some((v) => typeof v === 'number')) return rows[i];
    return null;
  };
  for (const g of report) {
    const row = last(g); const legend = Array.isArray(g.legend) ? g.legend.map((l) => String(l).toLowerCase()) : [];
    if (!row) continue;
    const at = (re) => { const i = legend.findIndex((l) => re.test(l)); return i >= 0 ? num(row[i]) : null; };
    if (/arc/i.test(g.name)) out.arc = at(/size|arc/);
    if (/memory/i.test(g.name)) out.used = at(/^used|used$|active/);
  }
  return out;
}

export function buildSnapshot({ now, sections, slow }) {
  const unavailable = [];
  const get = (k) => { const s = sections[k]; if (s && !s.ok) unavailable.push({ section: k, code: s.code }); return s?.ok ? s.v : null; };
  const info = get('info'); const pools = (get('pools') ?? []).map(normPool); const diskRaw = get('disks') ?? [];
  const services = normServices(get('services')); const smb = normSmb(get('smb')); const nfs = normNfs(get('nfs'));
  const replication = normTasks(get('replication'), 'replication'); const cloudsync = normTasks(get('cloudsync'), 'cloudsync');
  const alerts = normAlerts(get('alerts'));
  const poolOf = new Map();
  for (const p of pools) for (const g of Object.values(p.topology)) for (const v of g) for (const d of v.disks) poolOf.set(d, p.name);
  const disks = normDisks(Array.isArray(diskRaw) ? diskRaw : [], slow?.temps ?? sections.temps?.v, slow?.smart, poolOf);
  const maxTempC = disks.reduce((m, d) => (d.tempC !== null && (m === null || d.tempC > m) ? d.tempC : m), null);
  const system = info ? normSystem(info) : null;
  const active = alerts.filter((a) => !a.dismissed);
  const counts = { critical: active.filter((a) => a.level === 'critical').length, warning: active.filter((a) => a.level === 'warning').length, info: active.filter((a) => a.level === 'info').length };
  const poolBad = pools.some((p) => p.status !== 'ONLINE' || !p.healthy);
  return {
    ts: new Date(now).toISOString(), status: poolBad || unavailable.length ? 'degraded' : 'ok',
    system, memory: { total: system?.ramTotal ?? null, used: slow?.memory?.used ?? null, arc: slow?.memory?.arc ?? null },
    pools, disks, maxTempC, services, shares: { smb, nfs }, replication, cloudsync, alerts,
    alertCounts: { ...counts, total: active.length }, unavailable,
  };
}
