// Collecte d'un contrôleur : une session SSH par cycle (+ SNMP optionnel), snapshot normalisé, détection d'événements.
import { withSession } from './session.js';
import * as P from './parsers.js';
import { normConfig, normMac, AP_NAME } from './validate.js';
import { modelInfo } from './models.js';
import { fetchSnmp } from './snmp.js';
import { stateOf, pushSample, persistSnapshot, loadLatest } from './state.js';

const FAIL_BEFORE_DOWN = 2;
export const SLOW_MS = 60_000; // jeu « lent » : config générale des APs, détail des WLANs
const DETAIL_BUDGET_MS = 15_000; // temps max alloué aux `show client detail` d'un cycle
const MAX_DETAIL = 64;
const DISJOINED_KEEP_MS = 24 * 3_600_000;
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error' }));
const val = (r) => (r?.ok ? r.v : undefined);
const EV = 'cisco-mobility-express';

/** Lit le contrôleur (une session). Retourne des sorties déjà parsées ; seule `show sysinfo` est indispensable. */
export async function readController(cfg, ctx, { signal, st, now }) {
  return withSession(cfg, ctx, signal, async (s) => {
    const R = (cmd, parse) => wrap(s.run(cmd).then(parse));
    const sys = P.parseSysinfo(await s.run('show sysinfo'));
    const apSum = await R('show ap summary', P.parseApSummary);
    const wlanSum = await R('show wlan summary', P.parseWlanSummary);
    const cliSum = await R('show client summary', P.parseClientSummary);
    const advA = await R('show advanced 802.11a summary', P.parseAdvancedSummary);
    const advB = await R('show advanced 802.11b summary', P.parseAdvancedSummary);
    let cpu = null; let mem = null;
    if (!cfg.snmpEnabled) {
      if (!st.noCpuCmd) { const r = await R('show cpu', P.parseCpu); if (r.ok) cpu = r.v; else st.noCpuCmd = true; }
      if (!st.noMemCmd) { const r = await R('show memory statistics', P.parseMemory); if (r.ok) mem = r.v; else st.noMemCmd = true; }
    }

    // Jeu lent (60 s) : conserve l'ancien contenu en cas d'échec partiel.
    let slow = st.slow;
    if (!slow || now - st.slowAt > SLOW_MS) {
      const apCfg = new Map(slow?.apCfg ?? []); const wlanDet = new Map(slow?.wlanDet ?? []);
      for (const a of val(apSum)?.aps ?? []) {
        if (!AP_NAME.test(a.name) || signal?.aborted) continue;
        const r = await R(`show ap config general ${a.name}`, P.parseApConfigGeneral);
        if (r.ok) apCfg.set(a.name, r.v);
      }
      for (const w of val(wlanSum) ?? []) {
        if (!Number.isInteger(w.id) || w.id < 1 || w.id > 512 || signal?.aborted) continue;
        const r = await R(`show wlan ${w.id}`, P.parseWlanDetail);
        if (r.ok) wlanDet.set(w.id, r.v);
      }
      slow = { apCfg, wlanDet };
      st.slow = slow; st.slowAt = now;
    }

    // Détail client (RSSI/SNR/IP/état) : les plus anciens d'abord, dans la limite du budget de temps.
    const clients = val(cliSum)?.clients ?? [];
    const live = new Set(clients.map((c) => c.mac));
    for (const k of st.clientCache.keys()) if (!live.has(k)) st.clientCache.delete(k);
    const t0 = Date.now();
    const order = [...clients].sort((x, y) => (st.clientCache.get(x.mac)?.at ?? 0) - (st.clientCache.get(y.mac)?.at ?? 0)).slice(0, MAX_DETAIL);
    for (const c of order) {
      if (Date.now() - t0 > DETAIL_BUDGET_MS || signal?.aborted) break;
      const r = await R(`show client detail ${c.mac}`, P.parseClientDetail);
      if (r.ok) st.clientCache.set(c.mac, { d: r.v, at: now });
    }
    return { sys, apSum, wlanSum, cliSum, advA, advB, cpu, mem, apCfg: slow.apCfg, wlanDet: slow.wlanDet, details: new Map([...st.clientCache].map(([k, v]) => [k, v.d])) };
  });
}

const vlanOf = (iface) => { const m = iface ? /vlan\s*0*(\d{1,4})/i.exec(iface)?.[1] : null; return m ? Number(m) : null; };

/** Construit le snapshot normalisé (pure, exportée pour les tests). */
export function buildSnapshot({ raw, snmp, prev, cfg, now, dirty = false }) {
  const { sys, apSum, wlanSum, cliSum, advA, advB, apCfg, wlanDet, details } = raw;
  const unavailable = [];
  for (const [k, r] of Object.entries({ apSummary: apSum, wlanSummary: wlanSum, clientSummary: cliSum, adv11a: advA, adv11b: advB })) if (r && !r.ok) unavailable.push({ section: `cli:${k}`, code: r.code });
  if (snmp?.error) unavailable.push({ section: 'snmp', code: snmp.error });

  // ── WLANs ──
  const wlanRows = val(wlanSum) ?? (prev?.wlans ?? []).map((w) => ({ id: w.id, profile: w.profile, ssid: w.ssid, enabled: w.enabled, iface: w.iface }));
  const clientRows = val(cliSum)?.clients ?? [];
  const wlans = wlanRows.map((w) => {
    const d = wlanDet.get(w.id);
    return { id: w.id, profile: w.profile, ssid: w.ssid, enabled: w.enabled, iface: d?.iface ?? w.iface ?? null, vlan: d?.vlan ?? vlanOf(w.iface), security: d?.security ?? null };
  });
  const ssidOf = new Map(wlans.map((w) => [w.id, w.ssid]));

  // ── APs ──
  const parsedAps = val(apSum);
  const apListOk = !!parsedAps && (parsedAps.aps.length > 0 || parsedAps.count === 0);
  if (parsedAps && !apListOk) unavailable.push({ section: 'cli:apSummary', code: 'PARSE' });
  const rowsB = val(advB) ?? []; const rowsA = val(advA) ?? [];
  const radiosFor = (name) => {
    const b = rowsB.filter((r) => r.ap === name); const a = rowsA.filter((r) => r.ap === name);
    const mk = (r, slot, band) => ({ slot, band: r.channel ? P.bandOf(r.channel, slot) : band, channel: r.channel, channelAuto: r.channelAuto, txLevel: r.txLevel, txDbm: r.txDbm, txAuto: r.txAuto });
    const out = [];
    if (b[0]) { out.push(mk(b[0], 0, '2.4')); if (a[0]) out.push(mk(a[0], 1, '5')); }
    else if (a.length >= 2) out.push(mk(a[0], 0, '5'), mk(a[1], 1, '5'));
    else if (a.length === 1) out.push(mk(a[0], 1, '5'));
    return out;
  };
  const prevAps = new Map((prev?.aps ?? []).map((a) => [a.name, a]));
  let aps;
  if (apListOk) {
    aps = parsedAps.aps.map((a) => {
      const c = apCfg.get(a.name); const model = a.model ?? c?.model ?? null;
      return { name: a.name, model, modelInfo: modelInfo(model), ip: a.ip ?? c?.ip ?? null, mac: a.mac ?? c?.mac ?? null, status: a.status, uptimeSec: c?.uptimeSec ?? null, clients: a.clients, radios: radiosFor(a.name), missingSince: null };
    });
    const here = new Set(aps.map((a) => a.name));
    for (const p of prevAps.values()) { // AP absent du résumé = « Disjoined » (conservé 24 h)
      if (here.has(p.name)) continue;
      const since = p.missingSince ?? new Date(now).toISOString();
      if (now - Date.parse(since) > DISJOINED_KEEP_MS) continue;
      aps.push({ ...p, status: 'Disjoined', clients: 0, missingSince: since });
    }
  } else aps = [...prevAps.values()];

  // AP maître : `show sysinfo` si renseigné, sinon indice de `show ap config general`.
  const live = aps.filter((a) => a.status !== 'Disjoined');
  let masterAp = null;
  if (sys.masterAp) {
    const w = sys.masterAp.toLowerCase();
    masterAp = aps.find((a) => a.name.toLowerCase() === w || a.ip === sys.masterAp || a.mac === normMac(sys.masterAp))?.name ?? sys.masterAp;
  } else masterAp = live.find((a) => apCfg.get(a.name)?.masterHint === true)?.name ?? null;
  for (const a of aps) a.role = masterAp ? (a.name === masterAp ? 'Master' : 'Subordinate') : null;

  // ── Clients ──
  const apByName = new Map(aps.map((a) => [a.name, a]));
  const clients = clientRows.map((r) => {
    const d = details.get(r.mac);
    const apName = d?.ap ?? r.ap; const slot = d?.slot ?? r.slot;
    const wlanId = d?.wlanId ?? r.wlanId;
    return {
      mac: r.mac, ip: d?.ip ?? r.ip ?? null, hostname: d?.hostname ?? null, ap: apName, slot, wlanId, ssid: d?.ssid ?? ssidOf.get(wlanId) ?? null,
      protocol: d?.protocol ?? r.protocol ?? null, channel: d?.channel ?? null, band: P.bandOf(d?.channel, slot, apByName.get(apName)?.radios),
      rssi: d?.rssi ?? null, snr: d?.snr ?? null, state: d?.state ?? (r.status ? r.status.toUpperCase() : null), durationSec: d?.durationSec ?? null, username: d?.username ?? null,
    };
  });
  const perWlan = new Map(); for (const c of clients) perWlan.set(c.wlanId, (perWlan.get(c.wlanId) ?? 0) + 1);
  for (const w of wlans) w.clients = perWlan.get(w.id) ?? 0;
  const perAp = new Map(); for (const c of clients) perAp.set(c.ap, (perAp.get(c.ap) ?? 0) + 1);
  for (const a of aps) if (a.status !== 'Disjoined' && !parsedAps?.aps.some((x) => x.name === a.name)) a.clients = perAp.get(a.name) ?? a.clients;
  const clientsByBand = { '2.4': clients.filter((c) => c.band === '2.4').length, '5': clients.filter((c) => c.band === '5').length };

  const disjoined = aps.filter((a) => a.status === 'Disjoined');
  const alerts = disjoined.map((a) => ({ kind: 'ap-disjoined', id: a.name, severity: 'warning' }));
  const coreMissing = unavailable.some((u) => /apSummary|wlanSummary|clientSummary/.test(u.section));
  return {
    ts: new Date(now).toISOString(),
    status: disjoined.length || coreMissing ? 'degraded' : 'ok',
    controller: {
      name: sys.name, aireosVersion: sys.aireosVersion, ip: sys.ip, country: sys.country, masterAp,
      uptimeSec: snmp?.uptimeSec ?? sys.uptimeSec, cpuPct: snmp?.cpuPct ?? raw.cpu ?? null, memPct: snmp?.memPct ?? raw.mem ?? null,
      apsRegistered: aps.filter((a) => a.status === 'Registered').length, apsConfigured: aps.length,
      clientsTotal: sys.clients ?? clients.length, wlansTotal: wlans.length,
    },
    aps, wlans, clients, clientsByBand, alerts, unavailable, configDirty: dirty,
    transports: { snmp: !!snmp && !snmp.error, cli: true },
  };
}

function transitions(prev, snap, ctx, instance) {
  const emit = (type, payload, severity, persist = false) => ctx.events.emit(`${EV}.${type}`, payload, { instanceId: instance.id, severity, persist });
  if (!prev) return;
  const was = new Map((prev.aps ?? []).map((a) => [a.name, a.status]));
  for (const a of snap.aps) {
    const w = was.get(a.name);
    if (w && w !== 'Disjoined' && a.status === 'Disjoined') emit('ap-disjoined', { ap: a.name, model: a.model }, 'warning', true);
    else if (w === 'Disjoined' && a.status !== 'Disjoined') emit('ap-recovered', { ap: a.name }, 'info', true);
  }
  const from = prev.controller?.masterAp; const to = snap.controller.masterAp;
  if (from && to && from !== to) emit('master-failover', { from, to }, 'critical', true);
  const wasW = new Map((prev.wlans ?? []).map((w) => [w.id, w.enabled]));
  for (const w of snap.wlans) if (wasW.has(w.id) && wasW.get(w.id) !== w.enabled) emit('wlan-changed', { wlanId: w.id, ssid: w.ssid, enabled: w.enabled }, 'info', true);
}

/**
 * Collecte une instance. Un contrôleur injoignable est un *résultat* ({status:'down'}), jamais une exception.
 * Le scheduler tourne à tick fixe (5 s) ; `pollingIntervalSec` espace les collectes réelles.
 */
export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const every = Math.min(Math.max(Number(instance.config?.pollingIntervalSec) || 30, 10), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running;
  st.running = run(instance, ctx, signal, st, now).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, signal, st, now) {
  st.lastAt = now;
  const emit = (type, payload, o) => ctx.events.emit(`${EV}.${type}`, payload, { instanceId: instance.id, ...o });
  const fail = (code) => {
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
    emit('metrics', { status, error: code, ts: st.snapshot.ts }, { severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') emit('down', { error: code }, { severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  };
  let cfg;
  try { cfg = normConfig(instance.config); } catch (e) { return fail(e.code ?? 'invalid_target'); }
  const prev = await loadLatest(ctx, instance.id);

  let snmp = null;
  if (cfg.snmpEnabled) { const r = await wrap(fetchSnmp(cfg, ctx)); snmp = r.ok ? r.v : { error: r.code }; }
  let raw;
  try { raw = await readController(cfg, ctx, { signal, st, now }); } catch (e) { return fail(e.code ?? 'CONNECT'); }

  st.failures = 0;
  const snapshot = buildSnapshot({ raw, snmp, prev: prev?.aps ? prev : null, cfg, now, dirty: st.dirty });
  if (st.prevStatus === 'down') emit('recovered', {}, { severity: 'info', persist: true });
  transitions(prev?.controller ? prev : null, snapshot, ctx, instance);
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const c = snapshot.controller;
  const sample = { ts: snapshot.ts, apsOnline: c.apsRegistered, apsTotal: c.apsConfigured, clients: c.clientsTotal, clients5: snapshot.clientsByBand['5'], clients24: snapshot.clientsByBand['2.4'], cpu: c.cpuPct, mem: c.memPct };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample);
  emit('metrics', { status: snapshot.status, ts: snapshot.ts, controller: c, clientsByBand: snapshot.clientsByBand, alerts: snapshot.alerts }, { severity: 'info' });
  return { status: snapshot.status };
}
