import { createRedfish, normSystem, normThermal, normPower, normSel, normStorage, normMemory } from './redfish.js';
import { createIpmi } from './ipmi.js';
import { normConfig } from './validate.js';
import { stateOf, loadFan, pushSample, persistSnapshot } from './state.js';
import { enforceFailsafe, maxSafetyTemp } from './fan.js';

const SLOW_MS = 60_000; // inventaire, firmware, SEL : inutile à chaque tick (un iDRAC est lent)
const FAIL_BEFORE_DOWN = 2;
const HOT_HYSTERESIS_C = 3;
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));
const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);
const val = (r) => (r?.ok ? r.v : undefined);

async function fetchFast(cfg, ctx, signal) {
  const out = {};
  if (cfg.useRedfish) {
    const rf = createRedfish(cfg, ctx, { signal });
    const [system, thermal, power] = await Promise.all([wrap(rf.system()), wrap(rf.thermal()), wrap(rf.power())]);
    out.rf = { system, thermal, power };
  }
  const rfComplete = out.rf?.system.ok && out.rf.thermal.ok && out.rf.power.ok;
  if (cfg.useIpmi && !rfComplete) { // ipmi seul, ou repli du mode hybride
    const ip = createIpmi(cfg, ctx, { signal });
    const [sdr, power] = await Promise.all([wrap(ip.sdr()), wrap(ip.powerStatus())]);
    out.ipmi = { sdr, power };
  }
  return out;
}

async function fetchSlow(cfg, ctx, signal, fast) {
  const out = { at: Date.now() };
  if (cfg.useRedfish && fast.rf?.system.ok) {
    const rf = createRedfish(cfg, ctx, { signal });
    const [manager, storage, memory, sel] = await Promise.all([wrap(rf.manager()), wrap(rf.storage()), wrap(rf.memory()), wrap(rf.sel(30))]);
    Object.assign(out, { manager, storage, memory, sel });
  }
  if (cfg.useIpmi && (!out.manager?.ok || !out.sel?.ok)) {
    const ip = createIpmi(cfg, ctx, { signal });
    const [identity, sel] = await Promise.all([out.manager?.ok ? Promise.resolve({ ok: false }) : wrap(ip.identity()), out.sel?.ok ? Promise.resolve({ ok: false }) : wrap(ip.sel(30))]);
    Object.assign(out, { ipmiIdentity: identity, ipmiSel: sel });
  }
  return out;
}

const worst = (hs) => (hs.includes('Critical') ? 'Critical' : hs.includes('Warning') ? 'Warning' : hs.includes('OK') ? 'OK' : null);

/** Construit le snapshot normalisé (pure, exportée pour les tests). */
export function buildSnapshot({ fast, slow, fan, cfg, now }) {
  const rf = fast.rf; const ip = fast.ipmi;
  const unavailable = [
    ...Object.entries(rf ?? {}).filter(([, r]) => !r.ok).map(([section, r]) => ({ section: `redfish:${section}`, code: r.code })),
    ...Object.entries(ip ?? {}).filter(([, r]) => !r.ok).map(([section, r]) => ({ section: `ipmi:${section}`, code: r.code })),
  ];
  const sys = val(rf?.system) ? normSystem(val(rf.system), val(slow?.manager)) : null;
  const idIpmi = val(slow?.ipmiIdentity) ?? {};
  const sdr = val(ip?.sdr);
  const thermal = val(rf?.thermal) ? normThermal(val(rf.thermal)) : { temps: sdr?.temps ?? [], fans: sdr?.fans ?? [] };
  const power = val(rf?.power) ? normPower(val(rf.power)) : { watts: sdr?.watts ?? null, psus: sdr?.psus ?? [] };
  const inventory = val(slow?.storage) ? normStorage(val(slow.storage)) : { controllers: [], drives: [] };
  const memory = val(slow?.memory) ? normMemory(val(slow.memory)) : [];
  const sel = val(slow?.sel) ? normSel(val(slow.sel)) : val(slow?.ipmiSel) ? val(slow.ipmiSel).slice(0, 30) : (slow ? [] : null);

  const identity = {
    model: sys?.model ?? idIpmi.model ?? null, serviceTag: sys?.serviceTag ?? idIpmi.serviceTag ?? null, serial: sys?.serial ?? idIpmi.serial ?? null,
    biosVersion: sys?.biosVersion ?? null, bmcFirmware: sys?.bmcFirmware ?? idIpmi.bmcFirmware ?? null, vendor: cfg.vendor,
  };
  const powerState = sys?.powerState ?? val(ip?.power) ?? null;
  const componentHealth = worst([...thermal.temps.map((t) => t.health), ...thermal.fans.map((f) => f.health), ...power.psus.map((p) => p.health), ...inventory.drives.map((d) => d.health), ...memory.map((m) => m.health)].filter(Boolean));
  const health = sys?.health ?? componentHealth;

  const inlet = thermal.temps.find((t) => t.kind === 'inlet')?.celsius ?? null;
  const exhaust = thermal.temps.find((t) => t.kind === 'exhaust')?.celsius ?? null;
  const cpus = thermal.temps.filter((t) => t.kind === 'cpu');
  const rpms = thermal.fans.map((f) => f.rpm).filter((n) => typeof n === 'number');
  const safety = maxSafetyTemp({ temps: thermal.temps });

  const alerts = [];
  if (health === 'Critical' || health === 'Warning') alerts.push({ kind: 'health', severity: health === 'Critical' ? 'critical' : 'warning' });
  for (const p of power.psus) if (p.health && p.health !== 'OK') alerts.push({ kind: 'psu', id: p.name, severity: p.health === 'Critical' ? 'critical' : 'warning' });
  for (const f of thermal.fans) if (f.health && f.health !== 'OK') alerts.push({ kind: 'fan', id: f.name, severity: f.health === 'Critical' ? 'critical' : 'warning' });
  if (safety && safety.celsius >= cfg.maxTempC) alerts.push({ kind: 'overtemp', id: safety.sensor, severity: 'critical', celsius: safety.celsius });
  if (fan.latched) alerts.push({ kind: 'failsafe-latched', severity: 'warning' });
  if (fan.pending) alerts.push({ kind: 'failsafe-pending', severity: 'critical' });

  const reachable = Object.values(rf ?? {}).some((r) => r.ok) || Object.values(ip ?? {}).some((r) => r.ok);
  return {
    ts: new Date(now).toISOString(), status: !reachable ? 'down' : alerts.length || unavailable.length ? 'degraded' : 'ok',
    identity, powerState, health, ledOn: sys?.ledOn ?? null,
    temps: thermal.temps, fans: thermal.fans,
    power: { ...power, volts: sdr?.volts ?? [] },
    storage: inventory, memory, sel,
    totals: { watts: power.watts, inletC: inlet, exhaustC: exhaust, maxCpuC: cpus.length ? Math.max(...cpus.map((t) => t.celsius)) : null, maxTempC: safety?.celsius ?? null, avgRpm: avg(rpms) },
    fanControl: { mode: fan.mode, percent: fan.pct, latched: fan.latched, pending: fan.pending, supported: cfg.useIpmi && (cfg.vendor === 'dell-idrac' || cfg.vendor === 'supermicro-ipmi'), enabled: cfg.manualEnabled, thresholdC: cfg.maxTempC },
    alerts, unavailable,
  };
}

/** Compare deux snapshots et émet les événements de transition. */
export function transitions(prev, snap, ctx, instance, st, cfg) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  if (prev?.powerState && snap.powerState && prev.powerState !== snap.powerState) emit('server-oob.power-changed', { from: prev.powerState, to: snap.powerState }, 'info');
  if (prev?.health && snap.health && prev.health !== snap.health) emit('server-oob.health-changed', { from: prev.health, to: snap.health }, snap.health === 'Critical' ? 'critical' : snap.health === 'Warning' ? 'warning' : 'info');
  const faulty = new Set(snap.alerts.filter((a) => a.kind === 'psu').map((a) => a.id));
  for (const a of snap.alerts.filter((x) => x.kind === 'psu')) if (!st.faultPsu.has(a.id)) emit('server-oob.psu-fault', { psu: a.id }, a.severity);
  st.faultPsu = faulty;
  const t = snap.totals.maxTempC;
  if (t !== null) {
    if (!st.hot && t >= cfg.maxTempC) { st.hot = true; ctx.events.emit('server-oob.thermal-warning', { tempC: t, thresholdC: cfg.maxTempC }, { instanceId: instance.id, severity: 'warning', persist: true }); }
    else if (st.hot && t < cfg.maxTempC - HOT_HYSTERESIS_C) st.hot = false;
  }
}

/**
 * Collecte une instance. Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
 * `pollingIntervalSec` : le scheduler tourne à un tick fixe (5 s) ; on saute les ticks trop rapprochés.
 */
export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const every = Math.min(Math.max(Number(instance.config?.pollingIntervalSec) || 15, 5), 3600) * 1000;
  const now = Date.now();
  // Un mode manuel (ou un retour auto en attente) est surveillé à CHAQUE tick, même entre deux collectes.
  if (!force && st.lastAt && now - st.lastAt < every - 1000 && st.fan.mode !== 'manual' && !st.fan.pending) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running; // une seule collecte simultanée par instance
  st.running = run(instance, ctx, signal, st, now).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, signal, st, now) {
  st.lastAt = now;
  await loadFan(ctx, instance.id);
  let cfg; let fast = null; let code;
  try { cfg = normConfig(instance.config); fast = await fetchFast(cfg, ctx, signal); } catch (e) { code = e.code ?? 'error'; }
  const reachable = fast && (Object.values(fast.rf ?? {}).some((r) => r.ok) || Object.values(fast.ipmi ?? {}).some((r) => r.ok));

  if (!reachable) {
    code ??= Object.values(fast?.rf ?? {}).find((r) => !r.ok)?.code ?? Object.values(fast?.ipmi ?? {}).find((r) => !r.ok)?.code ?? 'CONNECT';
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
    if (cfg) await enforceFailsafe(null, cfg, ctx, instance, { signal }); // aveugle : pas de manuel
    if (st.snapshot) st.snapshot.fanControl = { ...(st.snapshot.fanControl ?? {}), mode: st.fan.mode, percent: st.fan.pct, latched: st.fan.latched, pending: st.fan.pending };
    ctx.events.emit('server-oob.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('server-oob.down', { error: code }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  }

  st.failures = 0;
  let slow = st.slow;
  if (!slow || now - slow.at > SLOW_MS) { slow = await fetchSlow(cfg, ctx, signal, fast); st.slow = slow; }
  let snapshot = buildSnapshot({ fast, slow, fan: st.fan, cfg, now });
  // Fail-safe AVANT les transitions/événements : c'est l'action la plus urgente du tick.
  if (await enforceFailsafe(snapshot, cfg, ctx, instance, { signal })) snapshot = buildSnapshot({ fast, slow, fan: st.fan, cfg, now });
  else if (st.fan.mode !== 'manual') st.blind = 0;
  if (st.snapshot?.identity) transitions(st.snapshot, snapshot, ctx, instance, st, cfg);
  if (st.prevStatus === 'down') ctx.events.emit('server-oob.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const sample = { ts: snapshot.ts, watts: snapshot.totals.watts, inlet: snapshot.totals.inletC, exhaust: snapshot.totals.exhaustC, maxCpu: snapshot.totals.maxCpuC, avgRpm: snapshot.totals.avgRpm, health: snapshot.health, power: snapshot.powerState };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  ctx.events.emit('server-oob.metrics', {
    status: snapshot.status, ts: snapshot.ts, powerState: snapshot.powerState, health: snapshot.health, totals: snapshot.totals,
    fanControl: snapshot.fanControl, alerts: snapshot.alerts,
  }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}

/** SEL à la demande (route UI / MCP) : met en cache 10 s dans l'état. */
export async function liveSel(instance, ctx, { signal } = {}) {
  const st = stateOf(instance.id);
  if (st.selCache && Date.now() - st.selCache.at < 10_000) return st.selCache.v;
  const cfg = normConfig(instance.config);
  let v = null; let err;
  if (cfg.useRedfish) { try { v = normSel(await createRedfish(cfg, ctx, { signal }).sel(30)); } catch (e) { err = e; } }
  if (!v && cfg.useIpmi) { try { v = (await createIpmi(cfg, ctx, { signal }).sel(30)).slice(0, 30); } catch (e) { err = e; } }
  if (!v) throw err;
  st.selCache = { at: Date.now(), v };
  return v;
}
