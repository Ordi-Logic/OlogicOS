import { createClient } from './client.js';
import { buildSnapshot } from './collectors.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));

async function fetchFast(api) {
  const [status, stats, filtering] = await Promise.all([wrap(api.getObject('status')), wrap(api.getObject('stats')), wrap(api.getObject('filtering/status'))]);
  return { status, stats, filtering };
}

/** Compare deux snapshots et émet les alertes sur transitions (rien d'autre qu'un id/compteur dans les payloads). */
export function transitions(snap, ctx, instance, st, cfg, now = Date.now()) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  // Protection coupée « anormalement longtemps » : seuil configurable, alerte une fois, puis retour à la normale.
  const thresholdMs = Math.min(Math.max(Number(cfg.protectionPauseAlertMin) || 30, 1), 1440) * 60_000;
  if (snap.protection && !snap.protection.enabled) {
    st.protOffSince ??= now;
    if (!st.protAlerted && now - st.protOffSince >= thresholdMs) {
      st.protAlerted = true;
      emit('adguard-home.protection-paused-long', { sinceMs: now - st.protOffSince, pausedUntil: snap.protection.pausedUntil }, 'warning');
    }
  } else if (snap.protection) {
    if (st.protAlerted) emit('adguard-home.protection-recovered', {}, 'info');
    st.protOffSince = null; st.protAlerted = false;
  }
  // Listes périmées : le 1er passage amorce seulement (pas de rafale à chaque redémarrage).
  const stale = new Set((snap.filters?.lists ?? []).filter((l) => l.stale).map((l) => l.id));
  if (snap.filters && st.staleIds) {
    for (const l of snap.filters.lists) {
      if (stale.has(l.id) && !st.staleIds.has(l.id)) emit('adguard-home.filter-outdated', { id: l.id, name: l.name, lastUpdated: l.lastUpdated }, 'warning');
    }
    for (const id of st.staleIds) if (!stale.has(id)) emit('adguard-home.filter-recovered', { id }, 'info');
  }
  if (snap.filters) st.staleIds = stale;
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
  let fast; let code;
  try { fast = await fetchFast(createClient(cfg, ctx, { signal })); } catch (e) { fast = null; code = e.code ?? 'error'; }

  // Injoignable = /status en échec (les autres sections peuvent échouer seules : snapshot dégradé).
  if (!fast?.status.ok) {
    code ??= fast?.status.code ?? 'CONNECT';
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
    ctx.events.emit('adguard-home.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('adguard-home.down', { error: code }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  }

  st.failures = 0;
  // Ancienneté maximale d'une liste de filtres (règles d'alertes, en jours) ; repli = 7 jours historiques.
  const staleDays = await ctx.getInstanceAlertThreshold?.(instance.id, 'adguard-home.filter-outdated').catch(() => null);
  const snapshot = buildSnapshot({ fast, now, ...(Number.isFinite(staleDays) ? { staleMs: staleDays * 86_400_000 } : {}) });
  transitions(snapshot, ctx, instance, st, cfg, now);
  if (st.prevStatus === 'down') ctx.events.emit('adguard-home.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const sample = { ts: snapshot.ts, queries: snapshot.kpi?.queries ?? null, blocked: snapshot.kpi?.blocked ?? null, blockedPct: snapshot.kpi?.blockedPct ?? null, avgMs: snapshot.kpi?.avgMs ?? null, protection: snapshot.protection?.enabled ?? null };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  ctx.events.emit('adguard-home.metrics', {
    status: snapshot.status, ts: snapshot.ts, protection: snapshot.protection, kpi: snapshot.kpi, alerts: snapshot.alerts,
  }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}
