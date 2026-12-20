// Collecte hybride : SNMP (Printer-MIB) d'abord, repli IPP (mode `auto`). Une cible injoignable est un RÉSULTAT (`down`), jamais une exception.
// Événements émis aux TRANSITIONS uniquement (le Gatekeeper d'incident-center compte le temps, pas les émissions).
import { normalizeConfig, codeOf, PrinterError } from './common.js';
import { collectSnmp } from './collectors/snmpPrinter.js';
import { collectIpp } from './collectors/ippPrinter.js';
import { deriveState } from './decode.js';
import { stateOf, persistSnapshot, persistHistory, purgeOld, pendingJobs, updateJob } from './state.js';
import { refreshJob } from './collectors/ippPrinter.js';

const BLOCKING = ['jammed', 'noPaper', 'noToner', 'doorOpen', 'serviceRequested', 'offline', 'overduePreventMaint'];
const HARDWARE = ['doorOpen', 'serviceRequested', 'offline', 'overduePreventMaint', 'inputTrayMissing', 'outputTrayMissing', 'markerSupplyMissing', 'outputFull'];
const CONSUMABLE = new Set(['toner', 'ink']);
export const DEFAULT_LOW_PCT = 15;

/** Alertes actives d'un instantané : Map clé → { event, recovery, severity, detail }. Fonction pure. */
export function activeAlerts(snap, lowPct = DEFAULT_LOW_PCT) {
  const out = new Map();
  if (snap.status === 'down') { out.set('offline', { event: 'printers.offline', recovery: 'printers.online', severity: 'warning' }); return out; }
  const errors = snap.errors ?? [];
  const cons = (snap.supplies ?? []).filter((s) => CONSUMABLE.has(s.kind) && !s.receptacle);
  let anyNumeric = false;
  for (const s of cons) {
    if (s.pct === null) continue;
    anyNumeric = true;
    if (s.pct === 0) out.set(`toner_empty:${s.color}`, { event: 'printers.toner_empty_down', recovery: 'printers.toner_empty_cleared', severity: 'critical', detail: { color: s.color, pct: 0, description: s.description } });
    else if (s.pct <= lowPct) out.set(`toner_low:${s.color}`, { event: 'printers.toner_low', recovery: 'printers.toner_recovered', severity: 'warning', detail: { color: s.color, pct: s.pct, description: s.description } });
  }
  // Repli sur les bits d'erreur lorsque le matériel ne publie aucun pourcentage exploitable.
  if (errors.includes('noToner') && ![...out.keys()].some((k) => k.startsWith('toner_empty'))) out.set('toner_empty:all', { event: 'printers.toner_empty_down', recovery: 'printers.toner_empty_cleared', severity: 'critical', detail: { color: 'all' } });
  if (errors.includes('lowToner') && !anyNumeric && !errors.includes('noToner')) out.set('toner_low:all', { event: 'printers.toner_low', recovery: 'printers.toner_recovered', severity: 'warning', detail: { color: 'all' } });
  if (errors.includes('jammed')) out.set('paper_jam', { event: 'printers.paper_jam_down', recovery: 'printers.paper_jam_cleared', severity: 'critical' });
  const traysEmpty = (snap.trays ?? []).length > 0 && snap.trays.every((t) => t.empty === true || t.level === 0);
  if (errors.includes('noPaper') || traysEmpty) out.set('paper_empty', { event: 'printers.paper_empty_low', recovery: 'printers.paper_empty_cleared', severity: 'warning' });
  const hw = errors.filter((e) => HARDWARE.includes(e));
  if (hw.length) out.set('hardware', { event: 'printers.hardware_failed', recovery: 'printers.hardware_resolved', severity: 'warning', detail: { errors: hw } });
  return out;
}

async function lowThreshold(ctx, instance) {
  try { const v = await ctx.getInstanceAlertThreshold(instance.id, 'printers.toner_low'); return Number.isFinite(Number(v)) && v !== null ? Number(v) : DEFAULT_LOW_PCT; } catch { return DEFAULT_LOW_PCT; }
}

/** Interroge l'imprimante selon `protocol` ; mémorise le protocole qui a répondu (auto). → instantané brut | { down, code } */
async function poll(ctx, cfg, st) {
  const order = cfg.protocol === 'snmp' ? ['snmp'] : cfg.protocol === 'ipp' ? ['ipp'] : (st.protocol === 'ipp' ? ['ipp', 'snmp'] : ['snmp', 'ipp']);
  let code = 'UNREACHABLE';
  for (const p of order) {
    try {
      const snap = p === 'snmp' ? await collectSnmp(ctx, cfg) : await collectIpp(ctx, cfg);
      if (cfg.protocol === 'auto') st.protocol = p;
      return { snap, label: p === 'snmp' ? `SNMPv${cfg.snmpVersion}` : cfg.ippUseTls ? 'IPPS' : 'IPP' };
    } catch (e) { code = e instanceof PrinterError && e.code === 'NO_SNMP' ? 'UNREACHABLE' : codeOf(e); }
  }
  return { down: true, code };
}

/** Dernier instantané frais (≤ maxAgeMs) sinon collecte ; verrou single-flight par instance. */
export async function snapshotOf(instance, ctx, { maxAgeMs = 60_000, signal } = {}) {
  const st = stateOf(instance.id);
  if (st.snapshot && Date.now() - st.lastAt <= maxAgeMs) return st.snapshot;
  return (await collect(instance, ctx, { force: true, signal })).snapshot;
}

export async function collect(instance, ctx, { force = false, signal } = {}) {
  const st = stateOf(instance.id);
  let cfg;
  try { cfg = normalizeConfig(instance.config); } catch { return { status: 'down', snapshot: st.snapshot, error: 'invalid_config' }; }
  const every = cfg.pollingIntervalSec * 1000;
  if (!force && Date.now() - st.lastAt < every * 0.95) return { status: st.snapshot?.status ?? 'unknown', snapshot: st.snapshot, skipped: true };
  if (st.inflight) return st.inflight; // single-flight (collecte planifiée + clic utilisateur)
  st.inflight = (async () => {
    const res = await poll(ctx, cfg, st);
    const now = Date.now();
    const base = { ts: now, name: instance.name, host: cfg.host, location: cfg.location, printEnabled: cfg.printEnabled, enabled: instance.enabled !== false, pollingIntervalSec: cfg.pollingIntervalSec, webUrl: `http://${cfg.host}` };
    let snap;
    if (res.down) {
      snap = { supplies: [], trays: [], lcd: [], ...(st.snapshot ?? {}), ...base, status: 'down', error: res.code, state: 'offline', errors: st.snapshot?.errors ?? [] };
    } else {
      const low = await lowThreshold(ctx, instance);
      const s = res.snap;
      const status = (s.errors ?? []).some((e) => BLOCKING.includes(e)) ? 'degraded' : 'ok';
      snap = { ...base, ...s, status, protocolLabel: res.label, error: null, lowPct: low, state: deriveState({ status, printerState: s.printerState, errors: s.errors, supplies: s.supplies, lowThreshold: low }) };
    }
    st.snapshot = snap; st.lastAt = now;
    await persistSnapshot(ctx, instance.id, snap);
    if (!res.down && st.historyDay !== new Date(now).toISOString().slice(0, 10)) await persistHistory(ctx, instance.id, snap);
    emitTransitions(instance, ctx, st, snap);
    await purgeOld(ctx, instance.id);
    if (!res.down) await refreshPending(instance, ctx, cfg).catch(() => {});
    ctx.events.emit('printers.metrics', { status: snap.status, state: snap.state, pageCount: snap.pageCount ?? null, supplies: (snap.supplies ?? []).map((x) => ({ color: x.color, kind: x.kind, pct: x.pct })), ts: now }, { instanceId: instance.id, severity: 'info' });
    return { status: snap.status, snapshot: snap };
  })().finally(() => { st.inflight = null; });
  return st.inflight;
}

function emitTransitions(instance, ctx, st, snap) {
  const next = activeAlerts(snap, snap.lowPct ?? DEFAULT_LOW_PCT);
  const ident = { name: instance.name, host: snap.host };
  for (const [key, a] of next) {
    if (st.active.has(key)) continue;
    ctx.events.emit(a.event, { ...ident, ...(a.detail ?? {}), ...(a.detail?.color ? { entity: { id: a.detail.color } } : {}), ...(key === 'offline' ? { error: snap.error } : {}) }, { instanceId: instance.id, severity: a.severity, persist: true });
  }
  for (const key of st.active) {
    if (next.has(key)) continue;
    const meta = KEY_META[key.split(':')[0]];
    const color = key.split(':')[1];
    if (meta) ctx.events.emit(meta, { ...ident, ...(color ? { color, entity: { id: color } } : {}) }, { instanceId: instance.id, severity: 'info', persist: true });
  }
  st.active = new Set(next.keys());
  st.prevStatus = snap.status;
}
const KEY_META = { offline: 'printers.online', toner_low: 'printers.toner_recovered', toner_empty: 'printers.toner_empty_cleared', paper_jam: 'printers.paper_jam_cleared', paper_empty: 'printers.paper_empty_cleared', hardware: 'printers.hardware_resolved' };

/** Résout les travaux IPP `submitted` (Get-Job-Attributes) : completed/failed + nombre de pages. */
async function refreshPending(instance, ctx, cfg) {
  for (const j of await pendingJobs(ctx, instance.id)) {
    const r = await refreshJob(ctx, cfg, j.ippJobId).catch(() => null);
    if (r?.status && r.status !== 'submitted') {
      await updateJob(ctx, instance.id, j._id, { status: r.status, pages: r.pages ?? null, ...(r.status === 'failed' ? { code: 'JOB_ABORTED' } : {}) });
      if (r.status === 'failed') ctx.events.emit('printers.print_job_failed', { name: instance.name, host: cfg.host, job: j.name, code: 'JOB_ABORTED' }, { instanceId: instance.id, severity: 'warning', persist: true });
    }
  }
}
