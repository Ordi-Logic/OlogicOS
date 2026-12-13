import { createClient } from './client.js';
import * as P from './parse.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const LIB_TTL_MS = 300_000;
const LIB_REFRESHING_TTL_MS = 30_000;
const RECENT_TTL_MS = 60_000;
export const RECENT_QUERY = { Recursive: true, SortBy: 'DateCreated', SortOrder: 'Descending', IncludeItemTypes: 'Movie,Episode,Series,MusicAlbum', Fields: 'DateCreated', Limit: 12 };
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));

export function buildSnapshot({ info, sessions, tasks, counts, folders, recent, now }) {
  const unavailable = [];
  const note = (section, r) => { if (!r.ok) unavailable.push({ section, code: r.code }); };
  note('sessions', sessions); note('tasks', tasks);
  if (counts) note('counts', counts);
  if (folders) note('libraries', folders);
  const sess = sessions.ok ? P.activeSessions(sessions.v).map(P.sessionOf) : [];
  const server = P.serverOf(info.v);
  const update = P.updateOf(info.v);
  const alerts = [];
  if (update.available) alerts.push({ kind: 'update', severity: 'warning' });
  return {
    ts: new Date(now).toISOString(),
    status: sessions.ok && tasks.ok ? 'ok' : 'degraded',
    server, update, sessions: sess, counts: P.countsOf(sess), bandwidth: P.bandwidthOf(sess),
    library: P.libraryCountsOf(counts?.ok ? counts.v : null),
    folders: folders?.ok ? P.foldersOf(folders.v) : [],
    tasks: tasks.ok ? P.tasksOf(tasks.v) : [],
    recent: recent ?? [],
    alerts, unavailable,
  };
}

/** Compare le snapshot à l'état précédent et émet les alertes sur transitions (aucun secret dans les payloads). */
export function transitions(snap, ctx, instance, st, cfg) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  const threshold = Math.min(Math.max(Number(cfg.transcodeAlertThreshold) || 3, 1), 100);
  const n = snap.counts.transcode;
  if (n >= threshold && !st.highLoad) { st.highLoad = true; emit('jellyfin.transcode.high_load', { transcodes: n, threshold, hw: snap.counts.transcodeHw, cpu: snap.counts.transcodeCpu }, 'warning'); }
  else if (n < threshold && st.highLoad) { st.highLoad = false; emit('jellyfin.transcode.recovered', { transcodes: n }, 'info'); }
  if (snap.update?.available) {
    const marker = snap.server.version ?? 'unknown';
    if (st.updateNotified !== marker) { st.updateNotified = marker; emit('jellyfin.update.available', { current: snap.server.version }, 'info'); }
  } else st.updateNotified = null;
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
    ctx.events.emit('jellyfin.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('jellyfin.server.offline', { error: code }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  };
  let api;
  try { api = createClient(cfg, ctx, { signal }); } catch (e) { st.failures += 1; return emitDown(st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded', e.code ?? 'error'); }

  const [info, sessions, tasks] = await Promise.all([wrap(api.json('System/Info')), wrap(api.json('Sessions')), wrap(api.json('ScheduledTasks'))]);
  // Injoignable = `GET /System/Info` en échec (les autres sections peuvent échouer seules : snapshot dégradé).
  if (!info.ok) {
    st.failures += 1;
    return emitDown(st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded', info.code);
  }
  st.failures = 0;

  const anyRefreshing = st.folders?.ok ? P.foldersOf(st.folders.v).some((f) => f.refreshing) : false;
  let counts = st.counts; let folders = st.folders;
  if (force || !counts || now - st.libAt > (anyRefreshing ? LIB_REFRESHING_TTL_MS : LIB_TTL_MS)) {
    const [c, f] = await Promise.all([wrap(api.json('Items/Counts')), wrap(api.json('Library/VirtualFolders'))]);
    // En cas d'échec on conserve la dernière valeur connue (mais on signale la section indisponible).
    counts = c.ok ? c : (st.counts ?? c); folders = f.ok ? f : (st.folders ?? f);
    st.counts = counts; st.folders = folders; st.libAt = now;
  }
  if (force || !st.recent || now - st.recentAt > RECENT_TTL_MS) {
    const r = await wrap(api.json('Items', RECENT_QUERY));
    if (r.ok) { st.recent = P.itemsOf(r.v, 12); st.recentAt = now; }
  }

  const snapshot = buildSnapshot({ info, sessions, tasks, counts, folders, recent: st.recent, now });
  transitions(snapshot, ctx, instance, st, cfg);
  if (st.prevStatus === 'down') ctx.events.emit('jellyfin.server.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const sample = { ts: snapshot.ts, streams: snapshot.counts.total, transcodes: snapshot.counts.transcode, mbps: snapshot.bandwidth.totalMbps, localMbps: snapshot.bandwidth.localMbps, remoteMbps: snapshot.bandwidth.remoteMbps };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  // Payload léger : aucun détail de session (utilisateurs, titres) sur le bus Socket.io.
  ctx.events.emit('jellyfin.metrics', { status: snapshot.status, ts: snapshot.ts, counts: snapshot.counts, bandwidth: snapshot.bandwidth, alerts: snapshot.alerts }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}
