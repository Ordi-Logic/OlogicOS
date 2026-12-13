import { createClient } from './client.js';
import * as P from './parse.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const FULL_REFRESH_MS = 600_000;
const RECENT_COMPLETION_S = 15 * 60;

/**
 * Compare le snapshot à l'état précédent et émet les alertes sur transitions. Aucun secret dans les payloads.
 * Première collecte = ligne de base : aucun événement `completed` (on ne rejoue pas l'historique).
 */
export function transitions(snap, ctx, instance, st, cfg, nowMs = Date.now()) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  const prev = st.torrentStates;
  const next = new Map(snap.torrents.map((t) => [t.hash, t.state]));
  if (prev) {
    for (const t of snap.torrents) {
      const before = prev.get(t.hash);
      if (!before || !(P.DL_STATES.has(before) || before === 'pausedDL' || before === 'stoppedDL')) continue;
      const doneNow = P.UP_STATES.has(t.state) || t.state === 'pausedUP' || t.state === 'stoppedUP';
      const recent = t.completionOn === null || t.completionOn >= nowMs / 1000 - RECENT_COMPLETION_S;
      if (doneNow && t.progress >= 1 && recent) emit('qbittorrent.torrent.completed', { hash: t.hash, name: t.name, category: t.category, size: t.size }, 'info');
    }
  }
  st.torrentStates = next;

  const conn = snap.server.connectionStatus;
  if (conn === 'disconnected' && st.connection !== 'disconnected' && st.connection !== null) emit('qbittorrent.connection.disconnected', { status: conn }, 'warning');
  else if (conn !== 'disconnected' && st.connection === 'disconnected') emit('qbittorrent.connection.recovered', { status: conn }, 'info');
  st.connection = conn;

  const thresholdGb = Math.min(Math.max(Number(cfg.lowDiskThresholdGb) || 20, 1), 100_000);
  const limit = thresholdGb * 1024 ** 3;
  const free = snap.server.freeSpace;
  if (free !== null && free >= 0) { // hystérésis : retour à la normale à +10 %
    if (free < limit && !st.lowDisk) { st.lowDisk = true; emit('qbittorrent.disk.low_space', { freeBytes: free, thresholdGb }, 'warning'); }
    else if (free > limit * 1.1 && st.lowDisk) { st.lowDisk = false; emit('qbittorrent.disk.recovered', { freeBytes: free }, 'info'); }
  }
}

/**
 * Collecte une instance. Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
 * `pollingIntervalSec` : le scheduler tourne à un tick fixe (5 s) ; on saute les ticks trop rapprochés.
 */
export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const cfg = instance.config ?? {};
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 10, 5), 3600) * 1000;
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
    ctx.events.emit('qbittorrent.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('qbittorrent.server.offline', { error: code }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  };
  const fail = (code) => { st.failures += 1; return emitDown(st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded', code ?? 'error'); };

  let data;
  try {
    const api = createClient(cfg, ctx, { signal });
    // Rafraîchissement complet périodique (ou premier tour) ; sinon deltas depuis le dernier `rid`.
    const full = !st.store.rid || now - st.store.fullAt > FULL_REFRESH_MS;
    data = await api.maindata(full ? 0 : st.store.rid);
  } catch (e) {
    st.store.rid = 0; // la session ou l'état serveur peut avoir changé : repartir d'un instantané complet
    return fail(e.code);
  }
  st.failures = 0;
  P.applyMaindata(st.store, data, now);

  const snapshot = P.buildSnapshot(st.store, now);
  transitions(snapshot, ctx, instance, st, cfg, now);
  if (st.prevStatus === 'down') ctx.events.emit('qbittorrent.server.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const c = snapshot.counts;
  const sample = {
    ts: snapshot.ts, dl: snapshot.server.dlSpeed, ul: snapshot.server.upSpeed, dlSession: snapshot.server.dlData, ulSession: snapshot.server.upData,
    active: c.active, downloading: c.downloading, seeding: c.seeding, errored: c.errored, freeSpace: snapshot.server.freeSpace, altSpeed: snapshot.server.altSpeed,
  };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  // Payload léger : aucun nom de torrent sur le bus Socket.io.
  ctx.events.emit('qbittorrent.metrics', { status: snapshot.status, ts: snapshot.ts, server: snapshot.server, counts: snapshot.counts }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}
