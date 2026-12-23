import { fetchSnmp, fetchSnmpTables, fetchSnmpNeighbors } from './snmp.js';
import { fastCli, slowData, cliUsable, SLOW_MS } from './cli.js';
import { driverFor, candidateFeatures, neighborFeatures } from './drivers/index.js';
import { mergeNeighbors, countNeighbors, eventNeighbors } from './neighbors.js';
import { resolveEndpoints } from './endpoints.js';
import { getModel } from './models.js';
import { normConfig, expandLayout, shortName, IFACE } from './validate.js';
import { stateOf, pushSample, persistSnapshot, persistNetwork } from './state.js';

const FAIL_BEFORE_DOWN = 2;
const wrap = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, code: e.code ?? 'error', ...(e.details?.stage ? { stage: e.details.stage } : {}) }));
const val = (r) => (r?.ok ? r.v : undefined);
const val2 = (r) => (r?.ok && Array.isArray(r.v) && r.v.length > 0 ? r.v : null);
const round1 = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);

/** Débit (bit/s) depuis deux relevés de compteurs ; null si remise à zéro ou premier relevé. */
export function rate(prev, cur, now) {
  if (!prev || cur === null || cur === undefined || now <= prev.t) return null;
  const d = cur - prev.v;
  return d < 0 ? null : Math.round((d * 8) / ((now - prev.t) / 1000));
}

/** Construit le snapshot normalisé (pure, exportée pour les tests). */
export function buildSnapshot({ model, cfg, snmp, cli, slow, counters, now, snmpTables = null, driver = null, neighborInfo = null }) {
  const cap = model.capabilities;
  const layout = expandLayout(model.layout);
  const snmpIf = new Map((snmp?.interfaces ?? []).map((i) => [i.short, i]));
  const statusRows = new Map((val(cli?.status) ?? []).map((r) => [r.name, r]));
  const poeCli = val(cli?.poe);
  const vlans = val(slow?.vlans) ?? [];
  const ifaceCfg = val(slow?.ifaceCfg) ?? {};
  const untaggedVlan = new Map();
  for (const v of vlans) for (const p of v.ports ?? []) if (!untaggedVlan.has(p)) untaggedVlan.set(p, v.id);
  const nextCounters = new Map();

  let base = layout;
  if (!base.length && snmp) { // profil générique : ports découverts via IF-MIB
    base = snmp.interfaces.filter((i) => IFACE.test(i.name)).map((i, n) => ({ name: i.name, group: 'discovered', role: 'access', media: 'rj45', row: 1, poe: false, l2: true, index: n + 1 }));
  }
  const ports = base.map((p) => {
    const k = shortName(p.name);
    const s = snmpIf.get(k); const c = statusRows.get(k); const cf = ifaceCfg[k];
    let state = s ? (s.admin === 'down' ? 'disabled' : s.oper) : c?.state ?? 'unknown';
    if (cf?.shutdown) state = 'disabled';
    const speed = state === 'up' ? s?.speedMbps ?? c?.speedMbps ?? null : null;
    let rx = null; let tx = null;
    if (s) {
      const pr = counters.get(s.ifIndex);
      rx = rate(pr?.in, s.inOctets, now); tx = rate(pr?.out, s.outOctets, now);
      nextCounters.set(s.ifIndex, { in: { v: s.inOctets, t: now }, out: { v: s.outOctets, t: now } });
    }
    const pp = poeCli?.ports?.[k];
    const poeOn = p.poe && cap.supportsPoe;
    return {
      name: p.name, group: p.group, role: p.role, media: p.media, row: p.row, index: p.index, l2: p.l2,
      state, speedMbps: speed, vlan: p.l2 ? untaggedVlan.get(k) ?? cf?.accessVlan ?? c?.vlan ?? s?.vlan ?? null : null,
      alias: s?.alias || c?.alias || cf?.description || null, rxBps: rx, txBps: tx,
      poe: poeOn ? { supported: true, admin: pp?.admin ?? null, oper: pp?.oper ?? null, watts: pp?.watts ?? s?.poeWatts ?? null } : { supported: false },
    };
  });

  const portWatts = ports.reduce((a, p) => a + (p.poe.watts ?? 0), 0);
  const poe = cap.supportsPoe ? {
    budgetWatts: cap.poeBudgetWatts || poeCli?.budgetWatts || snmp?.poe.budgetWatts || null,
    usedWatts: round1(poeCli?.usedWatts ?? snmp?.poe.usedWatts ?? (portWatts || null)),
  } : null;

  const ipBrief = val(slow?.ipBrief) ?? []; const ip6 = val(slow?.ip6Brief) ?? {};
  const routing = (cap.supportsRoutingTable || cap.supportsTunnels) && slow ? {
    interfaces: ipBrief.filter((r) => !/^tunnel/i.test(r.name)).map((r) => ({ name: r.name, ip: r.ip, up: r.up, status: r.status, ipv6: ip6[r.short]?.addresses ?? [] })),
    tunnels: (slow.tunnels ?? []).map((t) => ({ name: t.name, up: t.up === true && (ipBrief.find((r) => r.name === t.name)?.up ?? true), mode: t.mode ?? null, source: t.source ?? null, destination: t.destination ?? null })),
    routes: [...(val(slow.routes4) ?? []), ...(val(slow.routes6) ?? [])].slice(0, 300),
    nat: cap.supportsNat ? val(slow.nat) ?? null : null,
    at: new Date(slow.at).toISOString(),
  } : null;

  const wan = ports.filter((p) => p.role === 'wan-routed').map((p) => ({ name: p.name, up: p.state === 'up' }));
  const alerts = [];
  for (const w of wan) if (!w.up) alerts.push({ kind: 'wan', id: w.name, severity: 'critical' });
  for (const t of routing?.tunnels ?? []) if (!t.up) alerts.push({ kind: 'tunnel', id: t.name, severity: 'warning' });
  if (poe?.budgetWatts && poe.usedWatts !== null && poe.usedWatts / poe.budgetWatts > 0.95) alerts.push({ kind: 'poe-budget', severity: 'warning' });
  for (const p of ports) if (p.poe.oper && /fault|deny/.test(p.poe.oper)) alerts.push({ kind: 'poe-port', id: p.name, severity: 'warning' });

  const unavailable = [
    ...Object.entries(cli ?? {}).filter(([, r]) => r && r.ok === false).map(([k, r]) => ({ section: `cli:${k}`, code: r.code })),
    ...Object.entries(slow ?? {}).filter(([, r]) => r && typeof r === 'object' && (r.ok === false || r.stale)).map(([k, r]) => ({ section: `cli:${k}`, code: r.stale ?? r.code })),
  ];
  const upCount = ports.filter((p) => p.state === 'up').length;
  // Capacités DÉTECTÉES (vs candidates du profil) : un L3 sans pool DHCP, ou un switch L2, ont dhcpServer = false.
  const cand = candidateFeatures(model, driver);
  const dhcp = val(slow?.dhcp)?.pools ? val(slow.dhcp) : null;
  const capabilities = {
    dhcpServer: cand.dhcpServer && !!dhcp,
    arpTable: cand.arpTable && (!!val(slow?.arp)?.length || !!snmpTables?.arp?.length || (slow?.arp?.ok === true)),
    macTable: cand.macTable && (slow?.mac?.ok === true || !!snmpTables?.mac?.length),
    dhcpReservations: cand.dhcpReservations && !!dhcp && !!slow,
    // Voisins : détectés = réponse valide de la CLI (même vide) ou table SNMP présente.
    lldp: neighborInfo?.lldp === true,
    cdp: neighborInfo?.cdp === true,
  };
  for (const p of dhcp?.pools ?? []) if (p.usagePct !== null && p.usagePct >= 90) alerts.push({ kind: 'dhcp-pool', id: p.name, severity: 'warning' });
  const dhcpSummary = dhcp ? {
    pools: dhcp.pools.map((p) => ({ name: p.name, cidr: p.cidr, vlan: p.vlan, total: p.total, allocated: p.allocated, usagePct: p.usagePct })),
    total: dhcp.pools.reduce((a, p) => a + (p.total ?? 0), 0), allocated: dhcp.pools.reduce((a, p) => a + (p.allocated ?? 0), 0),
    bindings: dhcp.bindings.length, conflicts: dhcp.conflicts.length,
  } : null;
  return {
    snapshot: {
      ts: new Date(now).toISOString(), status: 'ok',
      identity: { modelId: model.modelId, modelName: model.modelName, vendor: model.vendor, deviceType: model.deviceType, osFamily: model.osFamily, sysName: snmp?.sysName ?? null, sysDescr: snmp?.sysDescr ?? null },
      uptimeSec: snmp?.uptimeSec ?? null, cpuPct: snmp?.cpuPct ?? null, memPct: snmp?.memPct ?? null, tempC: snmp?.tempC ?? null,
      ports, totals: { portsTotal: ports.length, portsUp: upCount, rxBps: ports.reduce((a, p) => a + (p.rxBps ?? 0), 0), txBps: ports.reduce((a, p) => a + (p.txBps ?? 0), 0) },
      poe, routing, wan, vlanCount: vlans.length || null, macCount: (val(slow?.mac) ?? snmpTables?.mac)?.length ?? null,
      capabilities, dhcp: dhcpSummary, neighbors: neighborInfo ? countNeighbors(neighborInfo.neighbors) : null,
      alerts, unavailable, transports: { snmp: !!snmp, cli: !!cli },
    },
    counters: nextCounters,
  };
}

function transitions(prev, snap, ctx, instance, st) {
  const emit = (type, payload, severity, persist = false) => ctx.events.emit(type, payload, { instanceId: instance.id, severity, persist });
  if (prev?.ports) {
    const was = new Map(prev.ports.map((p) => [p.name, p.state]));
    let n = 0;
    for (const p of snap.ports) {
      const w = was.get(p.name);
      if (w && w !== p.state && w !== 'unknown' && p.state !== 'unknown' && n++ < 10) emit('network-devices.port-changed', { port: p.name, from: w, to: p.state }, 'info');
    }
  }
  const seenWan = new Set();
  for (const w of snap.wan) {
    seenWan.add(w.name);
    if (st.wan.get(w.name) === true && !w.up) emit('network-devices.wan-down', { port: w.name }, 'critical', true);
    st.wan.set(w.name, w.up);
  }
  for (const t of snap.routing?.tunnels ?? []) {
    if (st.tunnels.get(t.name) === true && !t.up) emit('network-devices.tunnel-down', { tunnel: t.name }, 'warning', true);
    st.tunnels.set(t.name, t.up);
  }
  const faults = new Set(snap.alerts.filter((a) => a.kind === 'poe-port').map((a) => a.id));
  for (const id of faults) if (!st.poeFault.has(id)) emit('network-devices.poe-fault', { port: id }, 'warning', true);
  st.poeFault = faults;
}

/**
 * Collecte une instance. Une cible injoignable est un *résultat* ({status:'down'}), jamais une exception.
 * Le scheduler tourne à tick fixe (5 s) ; `pollingIntervalSec` espace les collectes réelles.
 */
export async function collect(instance, ctx, { signal, force = false } = {}) {
  const st = stateOf(instance.id);
  const every = Math.min(Math.max(Number(instance.config?.pollingIntervalSec) || 30, 10), 3600) * 1000;
  const now = Date.now();
  if (!force && st.lastAt && now - st.lastAt < every - 1000) return { status: st.snapshot?.status ?? 'unknown', skipped: true };
  if (st.running) return st.running;
  st.running = run(instance, ctx, signal, st, now, force).finally(() => { st.running = null; });
  return st.running;
}

async function run(instance, ctx, signal, st, now, force = false) {
  st.lastAt = now;
  const fail = (code) => {
    st.failures += 1;
    const status = st.failures >= FAIL_BEFORE_DOWN ? 'down' : 'degraded';
    st.snapshot = { ...(st.snapshot ?? {}), ts: new Date(now).toISOString(), status, error: code };
    ctx.events.emit('network-devices.metrics', { status, error: code, ts: st.snapshot.ts }, { instanceId: instance.id, severity: 'info' });
    if (status === 'down' && st.prevStatus !== 'down') ctx.events.emit('network-devices.down', { error: code }, { instanceId: instance.id, severity: 'warning', persist: true });
    st.prevStatus = status;
    return { status };
  };
  let cfg; let model;
  try { cfg = normConfig(instance.config); } catch (e) { return fail(e.code ?? 'invalid_target'); }
  try { model = await getModel(ctx, cfg.modelId); } catch { return fail('DB'); }
  if (!model) return fail('MODEL_NOT_FOUND');
  const driver = driverFor(model.osFamily);
  const useSnmp = model.capabilities.supportsSnmp;
  const useCli = cliUsable(cfg, model, driver);
  // Après un refus d'identifiants, on ne réessaie pas avant 5 min (un équipement peut verrouiller le compte) ; un rafraîchissement manuel passe outre.
  const paused = useCli && !force && st.cliPauseUntil > now ? st.cliPauseCode : null;

  const snmpP = useSnmp ? wrap(fetchSnmp(cfg, model, ctx)) : Promise.resolve(null);
  const snmpR = await snmpP;
  const snmp = val(snmpR) ?? null;
  const cliR = paused ? { ok: false, code: paused } : useCli ? await wrap(fastCli(cfg, model, driver, ctx, { signal, needStatus: !snmp })) : null;
  const cli = val(cliR) ?? null;
  const cliFailed = useCli && cliR && !cliR.ok;
  if (cliFailed && !paused && ['AUTH', 'ENABLE', 'HOST_KEY'].includes(cliR.code)) { st.cliPauseUntil = now + 300_000; st.cliPauseCode = cliR.code; }
  else if (useCli && cliR?.ok) st.cliPauseUntil = 0;
  const snmpFailed = useSnmp && snmpR && !snmpR.ok;
  const reachable = !!snmp || (!!cli && Object.values(cli).some((r) => r?.ok));
  if (!reachable) {
    const credential = ['AUTH', 'ENABLE', 'HOST_KEY'].includes(cliR?.code) ? cliR.code : null; // plus actionnable qu'un timeout SNMP
    return fail(credential ?? snmpR?.code ?? cliR?.code ?? 'CONNECT');
  }

  let slow = st.slow; let slowError = null;
  if (useCli && !cliFailed && (!slow || now - st.slowAt > SLOW_MS)) {
    try { slow = await slowData(instance, cfg, model, driver, ctx, { signal, force: true }); } catch (e) { slowError = { code: e.code ?? 'error', ...(e.details?.stage ? { stage: e.details.stage } : {}) }; } // ancien jeu conservé
  }
  st.failures = 0;
  // Repli SNMP (ARP / table MAC) : modèles sans CLI, ou CLI indisponible / sans ces commandes ; espacé comme le jeu lent.
  const feat = candidateFeatures(model, driver);
  const needArp = feat.arpTable && !val2(slow?.arp); const needMac = feat.macTable && !val2(slow?.mac);
  if (snmp && (needArp || needMac) && now - st.snmpTablesAt > SLOW_MS) {
    st.snmpTablesAt = now;
    try { st.snmpTables = await fetchSnmpTables(cfg, ctx, snmp.interfaces, { arp: needArp, mac: needMac }); } catch { /* repli : tables vides */ }
  }
  const snmpTables = needArp || needMac ? st.snmpTables : null;
  const neighborInfo = await neighborData({ cfg, ctx, st, snmp, slow, model, driver, now });
  const built = buildSnapshot({ model, cfg, snmp, cli, slow, counters: st.counters, now, snmpTables, driver, neighborInfo });
  const snapshot = built.snapshot;
  // Échec du jeu lent (VLAN, MAC, DHCP…) : signalé, sinon des onglets disparaissent sans explication.
  if (slowError) {
    snapshot.status = 'degraded';
    snapshot.unavailable.push({ section: 'cli', ...slowError });
    ctx.logger?.warn?.({ instanceId: instance.id, ...slowError }, 'network-devices: lecture détaillée en échec');
  }
  if (cliFailed || snmpFailed) {
    snapshot.status = 'degraded';
    if (cliFailed) snapshot.unavailable.push({ section: 'cli', code: cliR.code, ...(cliR.stage ? { stage: cliR.stage } : {}) });
    if (snmpFailed) snapshot.unavailable.push({ section: 'snmp', code: snmpR.code });
    const sig = `${cliFailed ? cliR.code : ''}/${snmpFailed ? snmpR.code : ''}`;
    if (st.lastWarn !== sig) { st.lastWarn = sig; ctx.logger?.warn?.({ instanceId: instance.id, cli: cliFailed ? cliR.code : null, stage: cliFailed ? cliR.stage ?? null : null, snmp: snmpFailed ? snmpR.code : null }, 'network-devices: collecte partielle'); }
  } else st.lastWarn = null;
  if (snapshot.alerts.some((a) => a.kind === 'wan') && snapshot.status === 'ok') snapshot.status = 'degraded';
  st.counters = built.counters;
  if (st.snapshot?.ports) transitions(st.snapshot, snapshot, ctx, instance, st); else transitions(null, snapshot, ctx, instance, st);
  if (st.prevStatus === 'down') ctx.events.emit('network-devices.recovered', {}, { instanceId: instance.id, severity: 'info', persist: true });
  st.prevStatus = snapshot.status;
  st.snapshot = snapshot;

  const sample = { ts: snapshot.ts, portsUp: snapshot.totals.portsUp, rxBps: snapshot.totals.rxBps, txBps: snapshot.totals.txBps, poeWatts: snapshot.poe?.usedWatts ?? null, cpu: snapshot.cpuPct, mem: snapshot.memPct, tempC: snapshot.tempC };
  pushSample(instance.id, sample);
  await persistSnapshot(ctx, instance.id, snapshot, sample, model.modelId);
  await publishNetwork({ ctx, instance, cfg, st, snapshot, slow, snmpTables, model, now, neighbors: neighborInfo?.neighbors ?? [] });
  ctx.events.emit('network-devices.metrics', { status: snapshot.status, ts: snapshot.ts, totals: snapshot.totals, poe: snapshot.poe, alerts: snapshot.alerts }, { instanceId: instance.id, severity: 'info' });
  return { status: snapshot.status };
}

/**
 * Inventaire réseau de l'équipement : { pools, bindings, conflicts, arp, endpoints } (mémoire + Mongo `network`).
 * Émet `network-devices.endpoints-updated` (résumé + compteurs, aucun secret) quand l'inventaire change.
 */
async function publishNetwork({ ctx, instance, cfg, st, snapshot, slow, snmpTables, model, now, neighbors = [] }) {
  const cap = snapshot.capabilities;
  if (!cap || (!cap.dhcpServer && !cap.arpTable && !cap.macTable && !cap.lldp && !cap.cdp)) return;
  const dhcp = val(slow?.dhcp)?.pools ? val(slow.dhcp) : null;
  const arp = val2(slow?.arp) ?? snmpTables?.arp ?? [];
  const macs = val2(slow?.mac) ?? snmpTables?.mac ?? [];
  const { endpoints, excludedPorts, uplinkPorts } = resolveEndpoints({ macs, arp, bindings: dhcp?.bindings ?? [], ports: snapshot.ports, neighbors });
  const net = {
    at: now, deviceName: snapshot.identity.sysName || instance.name, instanceName: instance.name, vendorModel: `${model.vendor} ${model.modelName}`, capabilities: cap, pools: dhcp?.pools ?? [], bindings: dhcp?.bindings ?? [], conflicts: dhcp?.conflicts ?? [], arp: arp.slice(0, 2000), endpoints, excludedPorts, neighbors, uplinkPorts,
    identity: { name: snapshot.identity.sysName || instance.name, host: cfg.host, deviceType: model.deviceType },
  };
  st.net = net;
  const sig = `${endpoints.length}|${net.bindings.length}|${arp.length}|${endpoints.map((e) => `${e.mac}${e.ip ?? ''}${e.port ?? ''}${e.hostname ?? ''}`).join(',')}`;
  await persistNetwork(ctx, instance.id, net);
  const nsig = neighbors.map((n) => `${n.localPort}|${n.remoteDeviceName}|${n.remotePort}|${n.remoteIp}|${n.deviceType}|${n.protocols.join('+')}`).join(',');
  if (nsig !== st.neighSig) {
    const first = st.neighSig === null; st.neighSig = nsig;
    if (!first || neighbors.length) ctx.events.emit('network-devices.neighbors-updated', { instanceId: instance.id, deviceName: net.deviceName, neighbors: eventNeighbors(neighbors) }, { instanceId: instance.id, severity: 'info' });
  }
  if (sig === st.netSig) return;
  st.netSig = sig;
  ctx.events.emit('network-devices.endpoints-updated', {
    instanceId: instance.id, deviceName: snapshot.identity.sysName || instance.name, vendorModel: `${model.vendor} ${model.modelName}`,
    dhcpPools: net.pools.map((p) => ({ name: p.name, cidr: p.cidr, vlan: p.vlan, total: p.total, allocated: p.allocated, usagePct: p.usagePct })),
    counts: { dhcpBindings: net.bindings.length, arpTable: arp.length, portMappings: endpoints.filter((e) => e.port).length, resolved: endpoints.filter((e) => e.ip).length },
  }, { instanceId: instance.id, severity: 'info' });
}

/**
 * Voisins LLDP/CDP fusionnés + capacités détectées. La CLI fait foi pour un protocole quand elle a répondu (même sans voisin) ;
 * sinon (pas de commande, échec, modèle SNMP seul) repli SNMP LLDP-MIB / CISCO-CDP-MIB, espacé comme les tables ARP/MAC.
 */
async function neighborData({ cfg, ctx, st, snmp, slow, model, driver, now }) {
  const nf = neighborFeatures(model, driver);
  if (!nf.lldp && !nf.cdp) return null;
  const cliLldp = slow?.lldp?.ok === true; const cliCdp = slow?.cdp?.ok === true;
  const need = { lldp: nf.lldp && !cliLldp, cdp: nf.cdp && !cliCdp };
  if (snmp && nf.snmp && (need.lldp || need.cdp) && now - st.snmpNbAt > SLOW_MS) {
    st.snmpNbAt = now;
    try { st.snmpNb = { ...(await fetchSnmpNeighbors(cfg, ctx, snmp.interfaces, need)), need }; } catch { /* repli : conserve le dernier jeu */ }
  }
  const sn = snmp && nf.snmp ? st.snmpNb : null;
  const useSn = (p) => !!sn && need[p] && sn.need?.[p] !== false;
  const lldp = val(slow?.lldp) ?? []; const cdp = val(slow?.cdp) ?? [];
  const neighbors = mergeNeighbors({ lldp, cdp, snmp: [...(useSn('lldp') ? sn.lldp : []), ...(useSn('cdp') ? sn.cdp : [])] });
  return { neighbors, lldp: cliLldp || (useSn('lldp') && sn.lldpSupported), cdp: cliCdp || (useSn('cdp') && sn.cdpSupported) };
}
