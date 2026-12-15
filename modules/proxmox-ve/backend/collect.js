import { createClient } from './client.js';
import * as C from './collectors.js';
import { stateOf, pushSample, persistSnapshot, rememberTasks } from './state.js';
import { collectUpdates } from './updates.js';
import { watchInstalls } from './upgrade.js';

const SLOW_MS = 60_000; // version PVE et services : inutile à chaque tick
const FAIL_BEFORE_DOWN = 2;
const HYSTERESIS = 3; // points sous le seuil avant de lever une alerte stockage
const CRITICAL_PCT = 95;
const STOP_TASKS = new Set(['qmshutdown', 'qmstop', 'vzshutdown', 'vzstop', 'hastop', 'qmsuspend']);
const GRACE_MS = 120_000;
const round1 = (n) => Math.round(n * 10) / 10;
const enc = encodeURIComponent;

const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));

async function fetchFast(api) {
  const [res, cluster, tasks] = await Promise.all([wrap(api.get('cluster/resources')), wrap(api.get('cluster/status')), wrap(api.get('cluster/tasks'))]);
  return { res, cluster, tasks };
}

async function fetchNodes(api, names) {
  const out = {};
  await Promise.all(names.map(async (n) => { out[n] = await wrap(api.get(`nodes/${enc(n)}/status`)); }));
  return out;
}

async function fetchSlow(api, names) {
  const version = await wrap(api.get('version'));
  const services = {};
  await Promise.all(names.map(async (n) => { services[n] = await wrap(api.get(`nodes/${enc(n)}/services`)); }));
  return { at: Date.now(), version, services };
}

/**
 * Construit le snapshot normalisé (pure, exportée pour les tests).
 * `activeStorage` : ids de stockages déjà en alerte (hystérésis).
 */
export function buildSnapshot({ fast, nodeStatus = {}, slow, now, warnPct = 85, activeStorage = new Set() }) {
  const v = (r) => (r?.ok ? r.v : undefined);
  const unavailable = [
    ...Object.entries(fast).filter(([, r]) => !r.ok).map(([section, r]) => ({ section, code: r.code })),
    ...Object.entries(nodeStatus).filter(([, r]) => !r.ok).map(([n, r]) => ({ section: `node:${n}`, code: r.code })),
  ];
  const { nodes: rawNodes, guests, storages } = C.normResources(v(fast.res));
  const cluster = C.normCluster(v(fast.cluster));
  const tasks = C.normTasks(v(fast.tasks));
  const version = v(slow?.version)?.version ?? null;

  const nodes = rawNodes.map((n) => {
    const ns = C.normNodeStatus(v(nodeStatus[n.name]));
    const sv = slow?.services?.[n.name];
    return { ...n, loadavg: ns?.loadavg ?? [], swap: ns?.swap ?? null, rootfs: ns?.rootfs ?? null, pveVersion: ns?.pveVersion ?? null, kernel: ns?.kernel ?? null, services: sv?.ok ? C.normServices(sv.v) : [] };
  });

  const alerts = [];
  for (const n of nodes) {
    if (n.status === 'offline') alerts.push({ kind: 'node-offline', id: n.name, severity: 'critical' });
    else if (n.status === 'online') {
      if ((n.memPct ?? 0) >= warnPct) alerts.push({ kind: 'node-memory', id: n.name, severity: 'warning', pct: n.memPct });
      if ((n.rootfs?.pct ?? 0) >= warnPct) alerts.push({ kind: 'node-rootfs', id: n.name, severity: 'warning', pct: n.rootfs.pct });
      for (const s of n.services) if (!s.running && !(s.name === 'corosync' && !cluster.clustered)) alerts.push({ kind: 'service-down', id: `${n.name}/${s.name}`, severity: 'warning' });
    }
  }
  for (const s of storages) {
    if (s.status !== 'available' || s.pct === null) continue;
    if (s.pct >= warnPct || (activeStorage.has(s.id) && s.pct >= warnPct - HYSTERESIS)) alerts.push({ kind: 'storage-high', id: s.id, severity: s.pct >= CRITICAL_PCT ? 'critical' : 'warning', pct: s.pct });
  }
  if (cluster.clustered && !cluster.quorate) alerts.push({ kind: 'quorum-lost', id: cluster.name ?? 'cluster', severity: 'critical' });

  const real = guests.filter((g) => !g.template);
  const online = nodes.filter((n) => n.status === 'online');
  const cpuCap = online.reduce((a, n) => a + (n.cpus ?? 0), 0);
  const memCap = online.reduce((a, n) => a + (n.maxMemB ?? 0), 0);
  const totals = {
    nodesOnline: online.length, nodesTotal: nodes.length,
    guestsRunning: real.filter((g) => g.status === 'running').length, guestsStopped: real.filter((g) => g.status === 'stopped').length, guestsPaused: real.filter((g) => g.status === 'paused').length,
    cpuPct: cpuCap ? round1(online.reduce((a, n) => a + (n.cpuPct ?? 0) * (n.cpus ?? 0), 0) / cpuCap) : null,
    memPct: memCap ? round1((online.reduce((a, n) => a + (n.memB ?? 0), 0) / memCap) * 100) : null,
  };
  const empty = nodes.length === 0; // jeton sans droits (séparation des privilèges) : /cluster/resources répond vide
  return { ts: new Date(now).toISOString(), status: alerts.length || empty ? 'degraded' : 'ok', ...(empty ? { error: 'NO_RESOURCES' } : {}), version, cluster, nodes, guests, storages, tasks, totals, alerts, unavailable };
}

/** Compare deux snapshots et émet les événements d'alerte (rien au 1er passage : pas de référence). */
export function transitions(prev, snap, ctx, instance, st, now = Date.now()) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  const pn = new Map(prev.nodes.map((n) => [n.name, n.status]));
  for (const n of snap.nodes) {
    const was = pn.get(n.name);
    if (was === 'online' && n.status === 'offline') emit('proxmox-ve.node-offline', { node: n.name, entity: { type: 'host', id: n.name, name: n.name }, rawOutput: 'status: offline' }, 'critical');
    else if (was === 'offline' && n.status === 'online') emit('proxmox-ve.node-recovered', { node: n.name, entity: { type: 'host', id: n.name, name: n.name } }, 'info');
  }
  const pg = new Map(prev.guests.map((g) => [g.id, g]));
  for (const g of snap.guests) {
    const was = pg.get(g.id);
    if (!was || g.template || was.status !== 'running' || g.status !== 'stopped') continue;
    const wanted = snap.tasks.some((t) => t.vmid === g.vmid && STOP_TASKS.has(t.type) && (t.running || now - (t.endedAtSec ?? 0) * 1000 < 5 * 60_000));
    const mine = now - (st.recent.get(g.vmid) ?? 0) < GRACE_MS;
    if (!wanted && !mine) emit('proxmox-ve.vm-stopped-unexpectedly', { vmid: g.vmid, name: g.name, node: g.node, type: g.type, entity: { type: g.type === 'lxc' ? 'container' : 'vm', id: String(g.vmid), name: `${g.type === 'lxc' ? 'CT' : 'VM'}-${g.vmid}${g.name ? ` (${g.name})` : ''}` }, rawOutput: `status: ${was.status} -> stopped\nnode: ${g.node}` }, 'warning');
  }
  const warnPct = Math.min(Math.max(Number(instance.config?.usageWarnPct) || 85, 50), 99);
  const stor = (id, pct) => ({ storage: id, pct, entity: { type: 'service', id, name: id }, metrics: [{ label: 'usage', value: pct, unit: '%', threshold: warnPct }] });
  const was = new Set(prev.alerts.filter((a) => a.kind === 'storage-high').map((a) => a.id));
  const cur = new Map(snap.alerts.filter((a) => a.kind === 'storage-high').map((a) => [a.id, a]));
  for (const [id, a] of cur) if (!was.has(id)) emit('proxmox-ve.storage-high-usage', stor(id, a.pct), a.severity);
  const byId = new Map(snap.storages.map((s) => [s.id, s]));
  for (const id of was) if (!cur.has(id) && byId.has(id)) emit('proxmox-ve.storage-recovered', stor(id, byId.get(id).pct), 'info');
}

/** Tâches terminées en erreur jamais vues (le 1er passage ne fait qu'amorcer la liste). */
function failedTasks(snap, ctx, instance, st) {
  if (st.seenTasks) {
    for (const t of snap.tasks) {
      if (st.seenTasks.has(t.upid) || t.running || t.ok) continue;
      ctx.events.emit('proxmox-ve.task-failed', { upid: t.upid, node: t.node, type: t.type, vmid: t.vmid, status: t.status, entity: { type: t.vmid != null ? 'vm' : 'host', id: String(t.vmid ?? t.node), name: t.vmid != null ? `VM-${t.vmid}` : t.node }, rawOutput: `task: ${t.type}\nupid: ${t.upid}\nstatus: ${t.status}` }, { instanceId: instance.id, severity: 'warning', persist: true });
    }
  }
  rememberTasks(instance.id, snap.tasks.filter((t) => !t.running).map((t) => t.upid));
}

/**
 * Collecte une instance. Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
 * `pollingIntervalSec` : le scheduler tourne à un tick fixe (5 s) ; on saute les ticks trop rapprochés.
 */
export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const cfg = instance.config ?? {};
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 15, 5), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running; // une seule collecte simultanée par instance
  st.running = run(instance, ctx, signal, st, cfg, now).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, signal, st, cfg, now) {
  st.lastAt = now;
  let api; let fast; let nodeStatus = {}; let code;
  let slow = st.slow;
  try {
    api = createClient(cfg, ctx, { signal });
    fast = await fetchFast(api);
    if (fast.res.ok) {
      const names = C.normResources(fast.res.v).nodes.filter((n) => n.status === 'online').map((n) => n.name);
      nodeStatus = await fetchNodes(api, names);
      if (!slow || now - slow.at > SLOW_MS) { slow = await fetchSlow(api, names); st.slow = slow; }
    }
  } catch (e) { fast = null; code = e.code ?? 'error'; }

  if (!fast?.res.ok) {
    code ??= fast?.res.code ?? 'CONNECT';
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
    ctx.events.emit('proxmox-ve.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('proxmox-ve.down', { error: code, entity: { type: 'host', name: instance.name }, rawOutput: `error: ${code}` }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  }

  st.failures = 0;
  const warnPct = Math.min(Math.max(Number(cfg.usageWarnPct) || 85, 50), 99);
  const snapshot = buildSnapshot({ fast, nodeStatus, slow, now, warnPct, activeStorage: st.activeStorage });
  if (st.snapshot?.nodes) transitions(st.snapshot, snapshot, ctx, instance, st, now);
  failedTasks(snapshot, ctx, instance, st);
  await watchInstalls(ctx, instance, snapshot);
  await collectUpdates(api, ctx, instance, snapshot, now);
  if (st.prevStatus === 'down') ctx.events.emit('proxmox-ve.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.activeStorage = new Set(snapshot.alerts.filter((a) => a.kind === 'storage-high').map((a) => a.id));
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const sample = {
    ts: snapshot.ts, nodes: snapshot.nodes.map((n) => ({ name: n.name, status: n.status, cpu: n.cpuPct, memPct: n.memPct, load1: n.loadavg[0] ?? null })),
    totals: snapshot.totals, storages: snapshot.storages.map((s) => ({ id: s.id, pct: s.pct })),
  };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  ctx.events.emit('proxmox-ve.metrics', {
    status: snapshot.status, ts: snapshot.ts, totals: snapshot.totals, alerts: snapshot.alerts,
    nodes: snapshot.nodes.map((n) => ({ name: n.name, status: n.status, cpuPct: n.cpuPct, memPct: n.memPct })),
    storages: snapshot.storages.map((s) => ({ id: s.id, pct: s.pct })),
  }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}
