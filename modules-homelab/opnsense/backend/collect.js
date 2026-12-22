import { createClient } from './client.js';
import * as C from './collectors.js';
import { listLeases } from './actions.js';
import { stateOf, pushSample, persistSnapshot } from './state.js';
import { refreshCapabilities, capsOf } from './plugins.js';
import * as Acme from './acme.js';
import * as Haproxy from './haproxy.js';
import * as Nginx from './nginx.js';

const SLOW_MS = 5 * 60_000; // firmware, nombre de règles, baux, VPN, disque, température : inutile toutes les 30 s
const FAIL_BEFORE_DOWN = 2;

const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));
const count = (r) => (r?.total ?? r?.rowCount ?? (Array.isArray(r?.rows) ? r.rows.length : null));

async function fetchFast(api) {
  const [ifaces, gateways, services, resources, time, activity, info, pf, traffic] = await Promise.all([
    wrap(api.get('interfaces/overview/interfacesInfo')), wrap(api.get('routes/gateway/status')), wrap(api.post('core/service/search', { current: 1, rowCount: 500, searchPhrase: '' })),
    wrap(api.get('diagnostics/system/systemResources')), wrap(api.get('diagnostics/system/systemTime')), wrap(api.get('diagnostics/activity/getActivity')),
    wrap(api.get('diagnostics/system/systemInformation')), wrap(api.post('diagnostics/firewall/query_states', { current: 1, rowCount: 1 })),
    wrap(api.get('diagnostics/traffic/interface')),
  ]);
  return { ifaces, gateways, services, resources, time, activity, info, pf, traffic };
}

async function fetchSlow(api) {
  const [firmware, disk, temps, rules, leases, wg, ovpn] = await Promise.all([
    wrap(api.get('core/firmware/status')), wrap(api.get('diagnostics/system/systemDisk')), wrap(api.get('diagnostics/system/systemTemperature')),
    wrap(api.post('firewall/filter/searchRule', { current: 1, rowCount: 1, searchPhrase: '' })), wrap(listLeases(api)),
    wrap(api.get('wireguard/service/show')), wrap(api.post('openvpn/service/search_sessions', { current: 1, rowCount: 1 })),
  ]);
  return { at: Date.now(), firmware, disk, temps, rules, leases, wg, ovpn };
}

/** Plugins détectés uniquement : aucun appel (donc aucun 404) pour un plugin absent. ACME suit le rythme lent. */
async function fetchPlugins(api, st, now) {
  const caps = capsOf(st);
  const out = { caps };
  const jobs = [];
  if (caps.haproxy) jobs.push(wrap(Haproxy.getStatus(api)).then((r) => { out.haproxy = r; }));
  if (caps.nginx) jobs.push(wrap(Nginx.getStatus(api)).then((r) => { out.nginx = r; }));
  if (caps.acme) {
    if (!st.acme || now - st.acme.at > SLOW_MS) jobs.push(wrap(Acme.listCertificates(api, now)).then((r) => { if (r.ok || !st.acme) st.acme = { at: now, ...r }; else st.acme.at = now; }));
  } else st.acme = null;
  await Promise.all(jobs);
  if (caps.acme) out.acme = st.acme;
  return out;
}

const svcState = (r) => (r?.ok ? r.v : 'error');

/** Construit le snapshot normalisé à partir des réponses (pure, exportée pour les tests). */
export function buildSnapshot({ fast, slow, counters, now, plugins }) {
  const v = (r) => (r?.ok ? r.v : undefined);
  const unavailable = Object.entries({ ...fast, ...slow }).filter(([k, r]) => k !== 'at' && r && r.ok === false).map(([k, r]) => ({ section: k, code: r.code }));
  const rawIfaces = C.normInterfaces(v(fast.ifaces), v(fast.traffic));
  const interfaces = C.withRates(rawIfaces, counters, now);
  const wan = C.pickWan(interfaces);
  const system = C.normSystem({ info: v(fast.info), time: v(fast.time), resources: v(fast.resources), activity: v(fast.activity), disk: v(slow.disk), temps: v(slow.temps), firmware: v(slow.firmware) });
  const gateways = C.normGateways(v(fast.gateways));
  const services = C.normServices(v(fast.services));
  const vpnWg = (v(slow.wg)?.rows ?? []).filter((p) => /up|connected|active/i.test(String(p['peer-status'] ?? p.status ?? ''))).length;
  const vpnOvpn = count(v(slow.ovpn)) ?? 0;
  const snapshot = {
    ts: new Date(now).toISOString(), system, interfaces, gateways, services,
    wan: wan ? { id: wan.id, status: wan.status, rxBps: wan.rxBps, txBps: wan.txBps } : null,
    pf: { states: count(v(fast.pf)) },
    counts: { rules: count(v(slow.rules)), leases: Array.isArray(v(slow.leases)) ? v(slow.leases).length : null, vpn: vpnWg + vpnOvpn },
    unavailable,
    capabilities: plugins?.caps ?? { haproxy: false, nginx: false, acme: false },
    proxy: {
      ...(plugins?.haproxy ? { haproxy: { status: svcState(plugins.haproxy) } } : {}),
      ...(plugins?.nginx ? { nginx: { status: svcState(plugins.nginx) } } : {}),
      ...(plugins?.acme?.ok ? { acme: Acme.summarize(plugins.acme.v) } : {}),
    },
  };
  return { snapshot, counters: C.counterSnapshot(rawIfaces, now) };
}

const LEVEL = { critical: 2, warning: 1 };
/** Alertes ACME au franchissement de seuil (pas à chaque collecte) et à l'apparition d'un échec de renouvellement. */
function acmeTransitions(prev, snap, emit) {
  const before = new Map((prev.proxy?.acme?.certs ?? []).map((c) => [c.uuid, c]));
  for (const c of snap.proxy?.acme?.certs ?? []) {
    const lvl = Acme.expiryLevel(c);
    const old = before.get(c.uuid);
    if (lvl && (LEVEL[lvl] > (old ? LEVEL[Acme.expiryLevel(old)] ?? 0 : 0))) emit('opnsense.acme.cert_expiring', { commonName: c.commonName, daysLeft: c.daysLeft, ca: c.ca, level: lvl, entity: { type: 'certificate', id: c.commonName, name: c.commonName }, metrics: [{ label: 'daysLeft', value: c.daysLeft, unit: 'd', threshold: lvl === 'critical' ? Acme.CRIT_DAYS : Acme.WARN_DAYS, direction: 'below' }], suggestedActions: [{ label: 'Renew ACME certificate', actionType: 'renew-cert', payload: { commonName: c.commonName } }] }, lvl);
    if (c.enabled && c.status === 'error' && old && old.status !== 'error') emit('opnsense.acme.renewal_failed', { commonName: c.commonName, daysLeft: c.daysLeft, ca: c.ca, entity: { type: 'certificate', id: c.commonName, name: c.commonName }, metrics: [{ label: 'daysLeft', value: c.daysLeft, unit: 'd', threshold: Acme.WARN_DAYS, direction: 'below' }], rawOutput: `status: error\nca: ${c.ca}`, suggestedActions: [{ label: 'Renew ACME certificate', actionType: 'renew-cert', payload: { commonName: c.commonName } }] }, 'error');
  }
}

function transitions(prev, snap, ctx, instance) {
  const emit = (type, payload, severity) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist: true });
  const pg = new Map((prev.gateways ?? []).map((g) => [g.name, g.health]));
  for (const g of snap.gateways) {
    if (pg.has(g.name) && pg.get(g.name) !== g.health) emit('opnsense.gateway-changed', { name: g.name, from: pg.get(g.name), to: g.health, rttMs: g.rttMs, lossPct: g.lossPct, entity: { type: 'service', id: g.name, name: `Gateway ${g.name}` }, metrics: [{ label: 'latency', value: g.rttMs, unit: 'ms', threshold: null }, { label: 'packetLoss', value: g.lossPct, unit: '%', threshold: null }], rawOutput: `health: ${pg.get(g.name)} -> ${g.health}` }, g.health === 'ok' ? 'info' : 'warning');
  }
  const ps = new Map((prev.services ?? []).map((s) => [s.id, s.running]));
  for (const s of snap.services) {
    if (ps.has(s.id) && ps.get(s.id) !== s.running) emit('opnsense.service-changed', { id: s.id, name: s.name, running: s.running, entity: { type: 'service', id: s.id, name: s.name }, rawOutput: `running: ${s.running}` }, s.running ? 'info' : 'warning');
  }
  acmeTransitions(prev, snap, emit);
  if ((prev.system?.firmware?.updates ?? 0) === 0 && (snap.system.firmware?.updates ?? 0) > 0) emit('opnsense.updates-available', { updates: snap.system.firmware.updates }, 'info');
}

/**
 * Collecte une instance. Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
 * `pollingIntervalSec` : le scheduler tourne à un tick fixe (10 s) ; on saute les ticks trop rapprochés.
 */
export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const cfg = instance.config ?? {};
  const every = Math.min(Math.max(Number(cfg.pollingIntervalSec) || 30, 10), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running; // une seule collecte simultanée par instance
  st.running = run(instance, ctx, signal, st, cfg, now, force).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, signal, st, cfg, now, force = false) {
  st.lastAt = now;
  let fast; let slow = st.slow; let code; let plugins;
  try {
    const api = createClient(cfg, ctx, { signal });
    fast = await fetchFast(api);
    if (!slow || now - slow.at > SLOW_MS) { slow = await fetchSlow(api); st.slow = slow; }
    if (Object.values(fast).some((r) => r.ok)) {
      await refreshCapabilities(api, st, { now, force });
      plugins = await fetchPlugins(api, st, now);
    }
  } catch (e) { fast = null; code = e.code ?? 'error'; }
  const reachable = fast && Object.values(fast).some((r) => r.ok);
  if (!reachable) {
    code ??= Object.values(fast ?? {}).find((r) => !r.ok)?.code ?? 'CONNECT';
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
    ctx.events.emit('opnsense.metrics', { status, error: code }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('opnsense.down', { error: code, entity: { type: 'host', name: instance.name }, rawOutput: `error: ${code}` }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  }
  const { snapshot, counters } = buildSnapshot({ fast, slow: slow ?? {}, counters: st.counters, now, plugins });
  st.counters = counters; st.failures = 0;
  snapshot.status = snapshot.gateways.some((g) => !['ok', 'pending'].includes(g.health)) ? 'degraded' : 'ok';
  if (st.snapshot?.gateways) transitions(st.snapshot, snapshot, ctx, instance); // rien à comparer au 1er passage
  if (st.prevStatus === 'down') ctx.events.emit('opnsense.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const sample = { ts: snapshot.ts, cpu: snapshot.system.cpuPct, memPct: snapshot.system.mem?.pct ?? null, diskPct: snapshot.system.disk?.pct ?? null, rxBps: snapshot.wan?.rxBps ?? null, txBps: snapshot.wan?.txBps ?? null, pfStates: snapshot.pf.states, gw: snapshot.gateways.map((g) => ({ name: g.name, health: g.health, rttMs: g.rttMs, stddevMs: g.stddevMs, lossPct: g.lossPct })) };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  ctx.events.emit('opnsense.metrics', { status: snapshot.status, cpuPct: sample.cpu, memPct: sample.memPct, wan: snapshot.wan, gateways: sample.gw.map((g) => ({ name: g.name, health: g.health, rttMs: g.rttMs })), ts: snapshot.ts }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}
