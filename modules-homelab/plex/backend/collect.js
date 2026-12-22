import { createClient } from './client.js';
import * as P from './parse.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const LIB_TTL_MS = 300_000;
const LIB_REFRESHING_TTL_MS = 30_000;
const RECENT_TTL_MS = 60_000;
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));
const SIZE0 = { 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': 0 };

/** Totaux d'éléments par section (films / séries ; épisodes pour les séries). Conserve l'ancienne valeur en cas d'échec. */
async function fetchTotals(api, sections, previous) {
  const totals = { ...previous };
  await Promise.all(sections.map(async (d) => {
    const id = String(d.key);
    const [all, eps] = await Promise.all([
      wrap(api.container(`library/sections/${id}/all`, SIZE0)),
      d.type === 'show' ? wrap(api.container(`library/sections/${id}/all`, { ...SIZE0, type: 4 })) : Promise.resolve(null),
    ]);
    const size = (r) => (r?.ok ? P.num(r.v.totalSize ?? r.v.size) : null);
    totals[id] = { count: size(all) ?? previous[id]?.count ?? null, episodes: d.type === 'show' ? size(eps) ?? previous[id]?.episodes ?? null : null };
  }));
  return totals;
}

export function buildSnapshot({ root, updater, sessions, sections, totals, recent, resources, now }) {
  const unavailable = [];
  const note = (section, r) => { if (!r.ok) unavailable.push({ section, code: r.code }); };
  note('sessions', sessions); note('libraries', sections); note('updater', updater); note('resources', resources);
  const sess = sessions.ok ? P.arr(sessions.v.Metadata).map(P.sessionOf) : [];
  const server = P.serverOf(root.v);
  const update = updater.ok ? P.updateOf(updater.v, server.version) : null;
  const counts = P.countsOf(sess);
  const alerts = [];
  if (update?.available) alerts.push({ kind: 'update', severity: 'warning' });
  return {
    ts: new Date(now).toISOString(),
    status: sessions.ok && sections.ok ? 'ok' : 'degraded',
    server, update, sessions: sess, counts, bandwidth: P.bandwidthOf(sess),
    libraries: sections.ok ? P.arr(sections.v.Directory).map((d) => P.libraryOf(d, totals)) : [],
    recent: recent ?? [],
    resources: resources.ok ? P.resourcesOf(resources.v) : null,
    alerts, unavailable,
  };
}

/** Compare le snapshot à l'état précédent et émet les alertes sur transitions (aucun secret dans les payloads). */
export function transitions(snap, ctx, instance, st, cfg) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  const threshold = Math.min(Math.max(Number(cfg.transcodeAlertThreshold) || 3, 1), 100);
  const n = snap.counts.transcode;
  if (n >= threshold && !st.highLoad) { st.highLoad = true; emit('plex.transcode.high_load', { transcodes: n, threshold, hw: snap.counts.transcodeHw, cpu: snap.counts.transcodeCpu }, 'warning'); }
  else if (n < threshold && st.highLoad) { st.highLoad = false; emit('plex.transcode.recovered', { transcodes: n }, 'info'); }
  if (snap.update?.available && st.updateNotified !== snap.update.version) {
    st.updateNotified = snap.update.version;
    emit('plex.update.available', { current: snap.server.version, available: snap.update.version }, 'info');
  } else if (snap.update && !snap.update.available) st.updateNotified = null;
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
  st.running = run(instance, ctx, signal, st, cfg, now, force).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, signal, st, cfg, now, force) {
  st.lastAt = now;
  const emitDown = (status, code) => {
    st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
    ctx.events.emit('plex.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('plex.server.offline', { error: code }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  };
  let api;
  try { api = createClient(cfg, ctx, { signal }); } catch (e) { st.failures += 1; return emitDown(st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded', e.code ?? 'error'); }

  const [root, updater, sessions, sections, resources] = await Promise.all([
    wrap(api.container('')), wrap(api.container('updater/status')), wrap(api.container('status/sessions')),
    wrap(api.container('library/sections')), wrap(api.container('statistics/resources', { timespan: 6 })),
  ]);
  // Injoignable = `GET /` en échec (les autres sections peuvent échouer seules : snapshot dégradé).
  if (!root.ok) {
    st.failures += 1;
    return emitDown(st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded', root.code);
  }
  st.failures = 0;

  const list = sections.ok ? P.arr(sections.v.Directory) : [];
  const anyRefreshing = list.some((d) => d.refreshing === true || d.refreshing === 1 || d.refreshing === '1');
  if (sections.ok && (force || now - st.libAt > (anyRefreshing ? LIB_REFRESHING_TTL_MS : LIB_TTL_MS))) {
    st.libTotals = await fetchTotals(api, list, st.libTotals);
    st.libAt = now;
  }
  if (force || !st.recent || now - st.recentAt > RECENT_TTL_MS) {
    const r = await wrap(api.container('library/recentlyAdded', { 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': 12 }));
    if (r.ok) { st.recent = P.arr(r.v.Metadata).slice(0, 12).map(P.mediaOf); st.recentAt = now; }
  }

  const snapshot = buildSnapshot({ root, updater, sessions, sections, totals: st.libTotals, recent: st.recent, resources, now });
  transitions(snapshot, ctx, instance, st, cfg);
  if (st.prevStatus === 'down') ctx.events.emit('plex.server.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const sample = {
    ts: snapshot.ts, streams: snapshot.counts.total, transcodes: snapshot.counts.transcode, mbps: snapshot.bandwidth.totalMbps,
    localMbps: snapshot.bandwidth.localMbps, remoteMbps: snapshot.bandwidth.remoteMbps,
    cpu: snapshot.resources?.hostCpu ?? null, mem: snapshot.resources?.hostMem ?? null, procCpu: snapshot.resources?.procCpu ?? null, procMem: snapshot.resources?.procMem ?? null,
  };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  // Payload léger : aucun détail de session (utilisateurs, titres) sur le bus Socket.io.
  ctx.events.emit('plex.metrics', { status: snapshot.status, ts: snapshot.ts, counts: snapshot.counts, bandwidth: snapshot.bandwidth, alerts: snapshot.alerts }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}
