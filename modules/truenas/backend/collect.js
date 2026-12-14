import { createClient } from './client.js';
import { buildSnapshot, normSmart, normMemory, HIGH_TEMP_C, TEMP_RECOVER_C } from './collectors.js';
import { listDatasets } from './actions.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const SLOW_EVERY_MS = 5 * 60_000;
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));

async function fetchFast(api) {
  const names = { info: 'system/info', pools: 'pool', disks: 'disk', services: 'service', smb: 'sharing/smb', nfs: 'sharing/nfs', replication: 'replication', cloudsync: 'cloudsync', alerts: 'alert/list' };
  const entries = await Promise.all(Object.entries(names).map(async ([k, path]) => [k, await wrap(k === 'info' ? api.getObject(path) : api.getArray(path))]));
  return Object.fromEntries(entries);
}

/** Températures à chaque cycle (alerte de surchauffe réactive). Repli sur un corps en liste si l'objet est refusé. */
async function fetchTemps(api, diskNames) {
  if (!diskNames.length) return null;
  const r = await wrap(api.post('disk/temperatures', { names: diskNames }).catch(() => api.post('disk/temperatures', diskNames)));
  return r.ok && r.v && typeof r.v === 'object' && !Array.isArray(r.v) ? r.v : null;
}

/** Jeu « lent » (toutes les 5 min) : SMART, mémoire/ARC, datasets. Chaque source est best-effort. */
async function fetchSlow(api, st) {
  const now = Math.floor(Date.now() / 1000);
  const smart = await wrap(api.getArray('smart/test/results'));
  const mem = await wrap(api.post('reporting/get_data', { graphs: [{ name: 'arcsize' }, { name: 'memory' }], reporting_query: { start: now - 180, end: now, aggregate: true } }));
  await wrap(listDatasets(api, st));
  return { smart: smart.ok ? normSmart(smart.v) : null, memory: mem.ok ? normMemory(mem.v) : null };
}

/** Compare à l'état précédent et émet les alertes sur transitions. Le 1er cycle amorce seulement (pas de rafale). */
export function transitions(snap, ctx, instance, st) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  const highTemp = st.highTempC ?? HIGH_TEMP_C; // seuil de l'instance (règles d'alertes), hystérésis conservée
  const cur = {
    badPools: new Map(snap.pools.map((p) => [p.name, p.status !== 'ONLINE' || !p.healthy])),
    hot: new Set(snap.disks.filter((d) => d.tempC !== null && d.tempC > highTemp).map((d) => d.name)),
    warm: new Set(snap.disks.filter((d) => d.tempC !== null && d.tempC > highTemp - (HIGH_TEMP_C - TEMP_RECOVER_C)).map((d) => d.name)),
    crit: new Set(snap.alerts.filter((a) => a.level === 'critical' && !a.dismissed).map((a) => a.id)),
    failed: new Set([...snap.replication, ...snap.cloudsync].filter((t) => t.state === 'FAILED').map((t) => `${t.kind}:${t.id}`)),
    scan: new Map(snap.pools.map((p) => [p.name, p.scan?.state ?? null])),
  };
  const prev = st.prev;
  if (prev) {
    for (const p of snap.pools) {
      const bad = cur.badPools.get(p.name); const was = prev.badPools.get(p.name);
      if (bad && was !== true) emit('truenas.pool-degraded', { pool: p.name, status: p.status, healthy: p.healthy }, 'critical');
      else if (!bad && was === true) emit('truenas.pool-recovered', { pool: p.name }, 'info');
      if (prev.scan.get(p.name) === 'SCANNING' && p.scan?.state === 'FINISHED') emit('truenas.scrub-finished', { pool: p.name, errors: p.scan.errors }, p.scan.errors ? 'warning' : 'info');
    }
    for (const d of snap.disks) {
      if (cur.hot.has(d.name) && !prev.hot.has(d.name)) emit('truenas.disk-high-temp', { disk: d.name, tempC: d.tempC, pool: d.pool }, 'warning');
    }
    // hystérésis : la sortie d'alerte n'a lieu qu'en dessous du seuil de retour
    for (const n of prev.hot) if (!cur.warm.has(n) && snap.disks.some((d) => d.name === n)) emit('truenas.disk-temp-recovered', { disk: n }, 'info');
    for (const a of snap.alerts) if (cur.crit.has(a.id) && !prev.crit.has(a.id)) emit('truenas.alert-critical', { id: a.id, klass: a.klass, message: a.message.slice(0, 200) }, 'critical');
    for (const t of [...snap.replication, ...snap.cloudsync]) if (t.state === 'FAILED' && !prev.failed.has(`${t.kind}:${t.id}`)) emit('truenas.replication-failed', { kind: t.kind, id: t.id, name: t.name }, 'warning');
  }
  // les disques encore « chauds » (entre 47 et 50 °C) restent en alerte tant qu'ils n'ont pas refroidi
  if (prev) for (const n of prev.hot) if (cur.warm.has(n)) cur.hot.add(n);
  st.prev = cur;
}

/**
 * Collecte une instance. Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
 * Le scheduler tourne à un tick fixe (5 s) ; l'espacement réel suit pollingIntervalSec.
 */
export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const cfg = instance.config ?? {};
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 30, 10), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running;
  st.running = run(instance, ctx, signal, st, now).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, signal, st, now) {
  st.lastAt = now;
  const cfg = instance.config ?? {};
  let sections; let code;
  try { sections = await fetchFast(createClient(cfg, ctx, { signal })); } catch (e) { sections = null; code = e.code ?? 'error'; }

  if (!sections?.info.ok) {
    code ??= sections?.info.code ?? 'CONNECT';
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
    ctx.events.emit('truenas.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('truenas.down', { error: code }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  }

  st.failures = 0;
  if (!st.slow || now - st.slowAt >= SLOW_EVERY_MS) {
    st.slow = await fetchSlow(createClient(cfg, ctx, { signal }), st).catch(() => st.slow ?? {});
    st.slowAt = now;
  }
  const names = sections.disks.ok ? sections.disks.v.map((d) => d.name ?? d.devname).filter(Boolean).slice(0, 200) : [];
  const temps = await fetchTemps(createClient(cfg, ctx, { signal }), names).catch(() => null);
  const snapshot = buildSnapshot({ now, sections, slow: { ...st.slow, temps } });
  st.highTempC = (await ctx.getInstanceAlertThreshold?.(instance.id, 'truenas.disk-high-temp').catch(() => null)) ?? HIGH_TEMP_C;
  transitions(snapshot, ctx, instance, st);
  if (st.prevStatus === 'down') ctx.events.emit('truenas.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const sample = { ts: snapshot.ts, load1: snapshot.system?.load1 ?? null, ramUsed: snapshot.memory.used, arc: snapshot.memory.arc, maxTempC: snapshot.maxTempC, alerts: snapshot.alertCounts.total };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  ctx.events.emit('truenas.metrics', {
    status: snapshot.status, ts: snapshot.ts, maxTempC: snapshot.maxTempC, alertCounts: snapshot.alertCounts,
    pools: snapshot.pools.map((p) => ({ name: p.name, status: p.status, pct: p.pct })),
  }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}
