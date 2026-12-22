import { createClient, BkError } from './client.js';
import * as C from './collectors.js';
import { classify, summarize } from './rpo.js';
import { stateOf, loadLatest, saveSnapshot, saveJobs, loadJobs, loadPushAssets, MAX_JOBS } from './state.js';

export const HIGH_USAGE_PCT = 85;
const CRITICAL_PCT = 95;
const HYSTERESIS = 3;
const FAIL_BEFORE_DOWN = 2;
const MAX_STORES = 20;
const MAX_CONTENT_CALLS = 30;
const TASK_WINDOW_SEC = 7 * 86_400;
const enc = encodeURIComponent;
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));

// ── Récupération par fournisseur : renvoie { assets, jobs, datastores, unavailable, extra } ou lève un BkError (cible injoignable) ──
async function fetchPbs(api, prev, now) {
  const usage = await wrap(api.get('status/datastore-usage'));
  if (!usage.ok) throw new BkError(usage.code);
  const unavailable = [];
  const stores = C.normDatastoreUsage(usage.v).slice(0, MAX_STORES);
  const tasksRes = await wrap(api.get('nodes/localhost/tasks', { limit: 200, since: Math.floor(now / 1000) - TASK_WINDOW_SEC }));
  if (!tasksRes.ok) unavailable.push({ section: 'tasks', code: tasksRes.code });
  const jobs = tasksRes.ok ? C.normPbsTasks(tasksRes.v) : [];
  const assets = []; const datastores = [];
  await Promise.all(stores.map(async (ds) => {
    const [st, groups, snaps] = await Promise.all([
      wrap(api.get(`admin/datastore/${enc(ds.store)}/status`, { verbose: 1 })),
      wrap(api.get(`admin/datastore/${enc(ds.store)}/groups`)),
      wrap(api.get(`admin/datastore/${enc(ds.store)}/snapshots`)),
    ]);
    const gc = st.ok ? C.normGcStatus(st.v) : { dedupFactor: null, gcUpid: null, pendingB: null };
    if (!st.ok) unavailable.push({ section: `status:${ds.store}`, code: st.code });
    datastores.push({ ...ds, dedupFactor: gc.dedupFactor, pendingB: gc.pendingB, lastGcAt: gc.gcUpid ? new Date((C.upidStart(gc.gcUpid) ?? 0) * 1000 || 0).toISOString() : null, gcUpid: gc.gcUpid });
    if (!groups.ok && !snaps.ok) { // aucune donnée fraîche : on garde les actifs connus plutôt que de les faire disparaître
      unavailable.push({ section: `assets:${ds.store}`, code: groups.code });
      assets.push(...(prev?.assets ?? []).filter((a) => a.store === ds.store));
      return;
    }
    if (!groups.ok) unavailable.push({ section: `groups:${ds.store}`, code: groups.code });
    if (!snaps.ok) unavailable.push({ section: `snapshots:${ds.store}`, code: snaps.code });
    assets.push(...C.normPbsAssets(ds.store, groups.ok ? groups.v : [], snaps.ok ? snaps.v : [], jobs));
  }));
  return { assets, jobs, datastores: datastores.sort((a, b) => a.store.localeCompare(b.store)), unavailable, extra: {} };
}

async function fetchPve(api, prev, now) {
  const res = await wrap(api.get('cluster/resources'));
  if (!res.ok) throw new BkError(res.code);
  const unavailable = [];
  const guests = C.normPveGuests(res.v); const nodes = C.normPveNodes(res.v);
  const [jobsRes, nbRes] = await Promise.all([wrap(api.get('cluster/backup')), wrap(api.get('cluster/backup-info/not-backed-up'))]);
  if (!jobsRes.ok) unavailable.push({ section: 'backup-jobs', code: jobsRes.code });
  if (!nbRes.ok) unavailable.push({ section: 'not-backed-up', code: nbRes.code });
  const tasks = []; const content = new Map(); let calls = 0; const seen = new Set();
  await Promise.all(nodes.map(async (n) => {
    const [t, sts] = await Promise.all([wrap(api.get(`nodes/${enc(n)}/tasks`, { typefilter: 'vzdump', limit: 200, since: Math.floor(now / 1000) - TASK_WINDOW_SEC })), wrap(api.get(`nodes/${enc(n)}/storage`, { content: 'backup' }))]);
    if (t.ok) tasks.push(...C.normPveTasks(t.v, n)); else unavailable.push({ section: `tasks:${n}`, code: t.code });
    if (!sts.ok) { unavailable.push({ section: `storage:${n}`, code: sts.code }); return; }
    for (const s of Array.isArray(sts.v) ? sts.v : []) {
      if (typeof s?.storage !== 'string' || s.active === 0 || s.enabled === 0) continue;
      const key = Number(s.shared) ? s.storage : `${n}/${s.storage}`;
      if (seen.has(key) || calls >= MAX_CONTENT_CALLS) continue;
      seen.add(key); calls += 1;
      const c = await wrap(api.get(`nodes/${enc(n)}/storage/${enc(s.storage)}/content`, { content: 'backup' }));
      if (!c.ok) { unavailable.push({ section: `content:${s.storage}`, code: c.code }); continue; }
      for (const [vmid, e] of C.normPveContent(c.v)) { // plusieurs stockages : on fusionne (points cumulés, plus récent gagnant)
        const p = content.get(vmid);
        if (!p) content.set(vmid, e);
        else { p.count += e.count; p.lastSuccessAt = !p.lastSuccessAt ? e.lastSuccessAt : !e.lastSuccessAt ? p.lastSuccessAt : (Date.parse(e.lastSuccessAt) > Date.parse(p.lastSuccessAt) ? e.lastSuccessAt : p.lastSuccessAt); if (e.newest > p.newest) Object.assign(p, { newest: e.newest, sizeBytes: e.sizeBytes, verifyState: e.verifyState }); }
      }
    }
  }));
  const jobs = tasks;
  return { assets: C.buildPveAssets(guests, content, jobs, nbRes.ok ? nbRes.v : []), jobs, datastores: [], unavailable, extra: { pveJobs: jobsRes.ok ? C.normPveBackupJobs(jobsRes.v) : (prev?.pveJobs ?? []), nodes } };
}

async function fetchTn(api, prev) {
  const [rep, cs] = await Promise.all([wrap(api.get('replication')), wrap(api.get('cloudsync'))]);
  if (!rep.ok && !cs.ok) throw new BkError(rep.code);
  const unavailable = [];
  const assets = []; const jobs = [];
  for (const [kind, r] of [['replication', rep], ['cloudsync', cs]]) {
    if (!r.ok) { unavailable.push({ section: kind, code: r.code }); assets.push(...(prev?.assets ?? []).filter((a) => a.taskKind === kind)); continue; }
    const n = C.normTnTasks(kind, r.v); assets.push(...n.assets); jobs.push(...n.jobs);
  }
  // Un état « en cours » ou en échec ne dit rien du dernier succès : on conserve celui déjà connu.
  const before = new Map((prev?.assets ?? []).map((a) => [a.assetId, a]));
  for (const a of assets) { const p = before.get(a.assetId); if (p?.lastSuccessAt && (!a.lastSuccessAt || Date.parse(p.lastSuccessAt) > Date.parse(a.lastSuccessAt))) a.lastSuccessAt = p.lastSuccessAt; if (!a.lastRunAt && p) { a.lastRunAt = p.lastRunAt; a.lastRunStatus = p.lastRunStatus; } }
  return { assets, jobs, datastores: [], unavailable, extra: {} };
}

async function fetchPush(ctx, instance) {
  const rows = await loadPushAssets(ctx, instance.id);
  const jobs = (await loadJobs(ctx, instance.id, { limit: MAX_JOBS })) ?? [];
  return { assets: rows, jobs, datastores: [], unavailable: [], extra: {} };
}

// ── Construction du snapshot (pure, exportée pour les tests) ──────────────────────────────────────────────────────────
export function buildSnapshot({ data, prev, now, maxAgeH, activeStores = new Set(), highPct = HIGH_USAGE_PCT }) {
  const assets = data.assets.map((a) => ({ ...a, ...classify(a, now, maxAgeH), updatedAt: new Date(now).toISOString() }))
    .sort((x, y) => ORDER[x.state] - ORDER[y.state] || x.name.localeCompare(y.name));
  const byId = new Map((prev?.jobs ?? []).map((j) => [j.jobId, j]));
  for (const j of data.jobs) byId.set(j.jobId, j); // données fraîches prioritaires
  const jobs = [...byId.values()].sort((x, y) => Date.parse(y.startedAt ?? 0) - Date.parse(x.startedAt ?? 0)).slice(0, MAX_JOBS);
  const datastores = data.datastores.map((d) => ({ ...d, alert: d.usedPct !== null && (d.usedPct >= highPct || (activeStores.has(d.store) && d.usedPct >= highPct - HYSTERESIS)) }));
  const summary = summarize(assets);
  const lastSuccessAt = assets.reduce((m, a) => (a.lastSuccessAt && (!m || Date.parse(a.lastSuccessAt) > Date.parse(m)) ? a.lastSuccessAt : m), null);
  const bad = summary.stale + summary.failed > 0 || datastores.some((d) => d.alert);
  return { ts: new Date(now).toISOString(), status: bad ? 'degraded' : 'ok', maxBackupAgeHours: maxAgeH, assets, jobs, datastores, summary, lastSuccessAt, unavailable: data.unavailable, ...data.extra };
}
const ORDER = { failed: 0, stale: 1, warning: 2, healthy: 3 };

/**
 * Compare deux snapshots et émet les événements (aucun au 1er passage : pas de référence).
 * `st.prevStates` : Map assetId→state ; `st.seenJobs` : Set des jobs déjà vus ; `st.activeStores` : datastores en alerte.
 */
export function diffEvents(snap, st, emit, { skipJobs = false } = {}) {
  const ready = st.prevStates !== null;
  if (ready) {
    for (const a of snap.assets) {
      const was = st.prevStates.get(a.assetId);
      if (a.state === 'stale' && was !== 'stale') emit('backup-monitor.sla-stale', { assetId: a.assetId, name: a.name, reason: a.reason, rpoAgeH: a.rpoAgeH, maxBackupAgeHours: snap.maxBackupAgeHours, entity: { type: 'backup-job', id: a.assetId, name: a.name ?? a.assetId }, metrics: a.rpoAgeH == null ? [] : [{ label: 'backupAge', value: a.rpoAgeH, unit: 'h', threshold: snap.maxBackupAgeHours }], rawOutput: a.reason ? `reason: ${a.reason}` : undefined }, 'warning');
      else if ((was === 'stale' || was === 'failed') && (a.state === 'healthy' || a.state === 'warning')) emit('backup-monitor.sla-recovered', { assetId: a.assetId, name: a.name, entity: { type: 'backup-job', id: a.assetId, name: a.name ?? a.assetId } }, 'info');
    }
    for (const d of snap.datastores) {
      const was = st.activeStores.has(d.store);
      if (d.alert && !was) emit('backup-monitor.datastore-high-usage', { store: d.store, pct: d.usedPct, entity: { type: 'service', id: d.store, name: `Datastore ${d.store}` }, metrics: [{ label: 'usage', value: d.usedPct, unit: '%', threshold: HIGH_USAGE_PCT }] }, d.usedPct >= CRITICAL_PCT ? 'critical' : 'warning');
      else if (!d.alert && was) emit('backup-monitor.datastore-recovered', { store: d.store, pct: d.usedPct, entity: { type: 'service', id: d.store, name: `Datastore ${d.store}` } }, 'info');
    }
    if (!skipJobs) {
      for (const j of snap.jobs) {
        if (j.status !== 'failed' || st.seenJobs.has(j.jobId) || !['backup', 'verify', 'replication', 'cloudsync'].includes(j.kind)) continue;
        emit('backup-monitor.job-failed', { jobId: j.jobId, kind: j.kind, assetId: j.assetId ?? null, store: j.store ?? null, entity: { type: 'backup-job', id: String(j.assetId ?? j.store ?? j.kind), name: `${j.kind} ${j.assetId ?? j.store ?? ''}`.trim() }, rawOutput: `kind: ${j.kind}\njobId: ${j.jobId}\nstatus: failed` }, 'warning'); // message d'erreur volontairement exclu
      }
    }
  }
  st.prevStates = new Map(snap.assets.map((a) => [a.assetId, a.state]));
  st.activeStores = new Set(snap.datastores.filter((d) => d.alert).map((d) => d.store));
  st.seenJobs = new Set([...(st.seenJobs ?? []), ...snap.jobs.filter((j) => j.status !== 'running').map((j) => j.jobId)].slice(-1000));
}

/**
 * Collecte une instance. Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
 * `pollingIntervalSec` : le scheduler tourne à un tick fixe (10 s) ; on saute les ticks trop rapprochés.
 */
export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const cfg = instance.config ?? {};
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 120, 30), 3600) * 1000;
  const now = Date.now();
  if (!force && !st.dirty && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running;
  st.running = run(instance, ctx, signal, st, cfg, now).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, signal, st, cfg, now) {
  st.lastAt = now; st.dirty = false;
  const prev = await loadLatest(ctx, instance.id);
  if (prev && st.prevStates === null) { // redémarrage : on reprend l'état connu comme référence (pas d'alerte « fantôme »)
    st.prevStates = new Map((prev.assets ?? []).map((a) => [a.assetId, a.state]));
    st.seenJobs = new Set((prev.jobs ?? []).map((j) => j.jobId));
    st.activeStores = new Set((prev.datastores ?? []).filter((d) => d.alert).map((d) => d.store));
  }
  const maxAgeH = Math.min(Math.max(Number(cfg.maxBackupAgeHours) || 26, 1), 720);
  let data; let code;
  try {
    if (cfg.providerType === 'webhook-push') data = await fetchPush(ctx, instance);
    else {
      const api = createClient(cfg, ctx, { signal });
      data = cfg.providerType === 'pbs' ? await fetchPbs(api, prev, now) : cfg.providerType === 'pve-backup' ? await fetchPve(api, prev, now) : cfg.providerType === 'truenas-sync' ? await fetchTn(api, prev) : (() => { throw new BkError('invalid_provider'); })();
    }
  } catch (e) { code = e.code ?? 'error'; }

  const emit = (type, payload, severity = 'info') => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: severity !== 'info' || type.endsWith('recovered') });
  if (code) {
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    st.snapshot = { ...(st.snapshot ?? prev ?? { assets: [], jobs: [], datastores: [], summary: summarize([]) }), ts: new Date(now).toISOString(), status, error: code };
    ctx.events.emit('backup-monitor.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('backup-monitor.down', { error: code, entity: { type: 'service', name: instance.name }, rawOutput: `error: ${code}` }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  }

  st.failures = 0;
  const highPct = (await ctx.getInstanceAlertThreshold?.(instance.id, 'backup-monitor.datastore-high-usage').catch(() => null)) ?? HIGH_USAGE_PCT;
  const snap = buildSnapshot({ data, prev: st.snapshot ?? prev, now, maxAgeH, activeStores: st.activeStores, highPct });
  diffEvents(snap, st, emit, { skipJobs: cfg.providerType === 'webhook-push' }); // push : l'échec est émis à la réception
  if (st.prevStatus === 'down') ctx.events.emit('backup-monitor.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snap.status; st.snapshot = snap;
  await saveJobs(ctx, instance.id, snap.jobs);
  await saveSnapshot(ctx, instance.id, snap);
  ctx.events.emit('backup-monitor.metrics', { status: snap.status, ts: snap.ts, summary: snap.summary }, { instanceId: instance.id, severity: 'info' });
  return { status: snap.status };
}
