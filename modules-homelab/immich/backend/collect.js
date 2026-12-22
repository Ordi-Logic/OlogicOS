import { createClient } from './client.js';
import * as P from './parse.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));

export function buildSnapshot({ about, storage, stats, jobs, now }) {
  const unavailable = [];
  const note = (section, r) => { if (!r.ok) unavailable.push({ section, code: r.code }); };
  note('storage', storage); note('statistics', stats); note('jobs', jobs);
  const jobList = jobs.ok ? P.jobsOf(jobs.v) : [];
  return {
    ts: new Date(now).toISOString(),
    status: jobs.ok && storage.ok ? 'ok' : 'degraded',
    server: P.serverOf(about.v),
    storage: storage.ok ? P.storageOf(storage.v) : null,
    stats: stats.ok ? P.statisticsOf(stats.v) : null, // /server/statistics exige un administrateur
    jobs: jobList,
    jobTotals: {
      active: jobList.reduce((n, j) => n + j.active, 0), waiting: jobList.reduce((n, j) => n + j.waiting, 0), failed: jobList.reduce((n, j) => n + j.failed, 0),
    },
    unavailable,
  };
}

/** Alertes sur transitions (aucun secret dans les payloads). */
export function transitions(snap, ctx, instance, st, cfg) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  const threshold = Math.min(Math.max(Number(cfg.storageAlertThreshold) || 90, 1), 100);
  const pct = snap.storage?.usagePct;
  if (pct !== null && pct !== undefined) {
    if (pct >= threshold && !st.storageHigh) { st.storageHigh = true; emit('immich.storage.high', { usagePct: pct, threshold }, 'warning'); }
    else if (pct < threshold && st.storageHigh) { st.storageHigh = false; emit('immich.storage.recovered', { usagePct: pct }, 'info'); }
  }
  const failed = snap.jobTotals.failed;
  if (failed > 0 && !st.jobsFailed) { st.jobsFailed = true; emit('immich.jobs.failed', { failed }, 'warning'); }
  else if (failed === 0) st.jobsFailed = false;
}

/**
 * Collecte une instance. Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
 * `pollingIntervalSec` : le scheduler tourne à un tick fixe (5 s) ; on saute les ticks trop rapprochés.
 */
export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const cfg = instance.config ?? {};
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 30, 5), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running; // une seule collecte simultanée par instance
  st.running = run(instance, ctx, signal, st, cfg, now).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, signal, st, cfg, now) {
  st.lastAt = now;
  const emitDown = (status, code) => {
    st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
    ctx.events.emit('immich.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('immich.server.offline', { error: code }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  };
  let api;
  try { api = createClient(cfg, ctx, { signal }); } catch (e) { st.failures += 1; return emitDown(st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded', e.code ?? 'error'); }

  const [about, storage, stats, jobs] = await Promise.all([
    wrap(api.json('api/server/about')), wrap(api.json('api/server/storage')), wrap(api.json('api/server/statistics')), wrap(api.json('api/jobs')),
  ]);
  // Injoignable = `GET api/server/about` en échec (les autres sections peuvent échouer seules : snapshot dégradé).
  if (!about.ok) {
    st.failures += 1;
    return emitDown(st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded', about.code);
  }
  st.failures = 0;

  const snapshot = buildSnapshot({ about, storage, stats, jobs, now });
  transitions(snapshot, ctx, instance, st, cfg);
  if (st.prevStatus === 'down') ctx.events.emit('immich.server.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const sample = { ts: snapshot.ts, usagePct: snapshot.storage?.usagePct ?? null, photos: snapshot.stats?.photos ?? null, videos: snapshot.stats?.videos ?? null, jobsActive: snapshot.jobTotals.active, jobsWaiting: snapshot.jobTotals.waiting, jobsFailed: snapshot.jobTotals.failed };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  ctx.events.emit('immich.metrics', { status: snapshot.status, ts: snapshot.ts, storage: snapshot.storage, totals: snapshot.jobTotals }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}
