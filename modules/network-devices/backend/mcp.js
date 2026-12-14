// ctx.instance est résolu et autorisé par le cœur (secrets déchiffrés, jamais renvoyés).
// Les erreurs exposées sont des codes : aucun secret dans les messages.
import { collect } from './collect.js';
import { slowData } from './cli.js';
import * as A from './actions.js';
import { stateOf, loadLatest, loadNetwork, audit } from './state.js';
import { shortName } from './validate.js';
import { matchEndpoint } from './endpoints.js';
import { mergeNeighbors } from './neighbors.js';
import { tracePhysicalPath as buildPath } from './path.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };

async function fresh(ctx) {
  const st = stateOf(ctx.instance.id);
  if (!st.snapshot || Date.now() - st.lastAt > 60_000) await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  return (await loadLatest(ctx, ctx.instance.id)) ?? null;
}
const brief = (p) => ({ name: p.name, role: p.role, state: p.state, speedMbps: p.speedMbps, vlan: p.vlan, rxBps: p.rxBps, txBps: p.txBps, poe: p.poe.supported ? { oper: p.poe.oper, watts: p.poe.watts } : undefined });

export const getDeviceStatus = (_a, ctx) => guard(async () => {
  const s = await fresh(ctx);
  if (!s?.identity) return { instanceId: ctx.instance.id, name: ctx.instance.name, status: s?.status ?? 'unknown', error: s?.error };
  return {
    instanceId: ctx.instance.id, name: ctx.instance.name, status: s.status, ts: s.ts, identity: s.identity, uptimeSec: s.uptimeSec, cpuPct: s.cpuPct, memPct: s.memPct, tempC: s.tempC,
    totals: s.totals, poe: s.poe, wan: s.wan, tunnels: s.routing?.tunnels, alerts: s.alerts, ports: s.ports.map(brief),
  };
});

export const getInterfaceDetails = (args, ctx) => guard(async () => {
  const { model, cfg, driver } = await A.context(ctx.instance, ctx, { needCli: false });
  const port = A.findPort(model, args.interface);
  const s = await fresh(ctx);
  const p = s?.ports?.find((x) => shortName(x.name) === shortName(port.name));
  let macs = []; let l3 = null;
  if (driver?.prompt) {
    try { const slow = await slowData(ctx.instance, cfg, model, driver, ctx, { signal: ctx.signal }); macs = (slow.mac?.ok ? slow.mac.v : []).filter((m) => m.port === shortName(port.name)).slice(0, 100); } catch { /* CLI indisponible */ }
  }
  if (s?.routing) l3 = s.routing.interfaces.find((i) => shortName(i.name) === shortName(port.name)) ?? null;
  return { instanceId: ctx.instance.id, interface: port.name, role: port.role, media: port.media, ...(p ? brief(p) : {}), alias: p?.alias ?? null, poeSupported: model.capabilities.supportsPoe && port.poe, l3, learnedMacs: macs };
});

export const configureInterface = (args, ctx) => guard(async () => {
  const r = await A.interfaceAction(ctx.instance, ctx, { iface: args.interface, action: args.action, vlan: args.vlan, seconds: args.seconds }, { signal: ctx.signal });
  await audit(ctx, ctx.instance, 'interface', `${args.interface}:${args.action}`, 'ok', 'mcp');
  return r;
});

export const getRoutingAndTunnels = (_a, ctx) => guard(async () => {
  const { model, cfg, driver } = await A.context(ctx.instance, ctx);
  if (!model.capabilities.supportsRoutingTable && !model.capabilities.supportsTunnels) return { instanceId: ctx.instance.id, supported: false };
  await slowData(ctx.instance, cfg, model, driver, ctx, { signal: ctx.signal, maxAge: 30_000 });
  await collect(ctx.instance, ctx, { signal: ctx.signal, force: true });
  const r = (await loadLatest(ctx, ctx.instance.id))?.routing;
  return { instanceId: ctx.instance.id, supported: true, interfaces: r?.interfaces ?? [], tunnels: r?.tunnels ?? [], routes: (r?.routes ?? []).slice(0, 200), nat: r?.nat ?? null };
});

export const saveConfig = (_a, ctx) => guard(async () => {
  const r = await A.saveConfig(ctx.instance, ctx, { signal: ctx.signal });
  await audit(ctx, ctx.instance, 'save', 'config', 'ok', 'mcp');
  return r;
});

/** Faits de topologie (contrat factsVersion 1 de network-topology) : ports, MAC apprises par port, voisins LLDP/CDP, tunnels. Lecture seule. */
export const getTopologyFacts = (_a, ctx) => guard(async () => {
  const { model, cfg, driver } = await A.context(ctx.instance, ctx, { needCli: false });
  const s = await fresh(ctx);
  let slow = null;
  if (driver?.prompt) { try { slow = await slowData(ctx.instance, cfg, model, driver, ctx, { signal: ctx.signal }); } catch { /* CLI indisponible : ports seuls */ } }
  const ok = (r) => (r?.ok ? r.v : []);
  const macRows = ok(slow?.mac);
  const own = [...new Set(macRows.filter((m) => m.type === 'self').map((m) => m.mac))];
  const byPort = new Map();
  for (const m of macRows) if (m.type !== 'self') { if (!byPort.has(m.port)) byPort.set(m.port, []); byPort.get(m.port).push(m.mac); }
  const host = String(ctx.instance.config?.host ?? '');
  const ips = [...(/^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? [host] : []), ...((s?.routing?.interfaces ?? []).map((i) => String(i.ip ?? '').split('/')[0]).filter((i) => /^\d{1,3}(\.\d{1,3}){3}$/.test(i)))];
  const net = await loadNetwork(ctx, ctx.instance.id);
  const status = s?.status === 'down' ? 'down' : s?.status === 'degraded' ? 'degraded' : s ? 'up' : 'unknown';
  return {
    factsVersion: 1, priority: 70, ts: Date.now(),
    arp: (net?.arp ?? []).filter((a) => !a.self).slice(0, 2000).map((a) => ({ ip: a.ip, mac: a.mac, iface: a.interface })),
    hosts: (net?.endpoints ?? []).filter((e) => e.port || e.ip).slice(0, 2000).map((e) => ({ deviceKey: 'self', mac: e.mac, ip: e.ip, hostname: e.hostname, vendor: e.vendor, port: e.port, vlan: e.vlan, speedMbps: e.speedMbps, poeW: e.poeW, dhcpType: e.dhcp?.type ?? null })),
    dhcpConflicts: (net?.conflicts ?? []).slice(0, 100).map((c) => ({ deviceKey: 'self', ip: c.ip })),
    devices: [{ key: 'self', role: model.deviceType === 'router' ? 'gateway' : 'switch', name: s?.identity?.sysName || ctx.instance.name, macs: own, ips: [...new Set(ips)], model: model.modelName ?? null, status }],
    ports: (s?.ports ?? []).map((p) => ({ deviceKey: 'self', name: p.name, speedMbps: p.speedMbps, status: p.state === 'up' ? 'up' : 'down', mode: p.role === 'uplink' ? 'trunk' : 'access', nativeVlan: p.vlan ?? null, allowedVlans: [], poeW: p.poe?.watts ?? null, rxBps: p.rxBps, txBps: p.txBps, learnedMacs: (byPort.get(shortName(p.name)) ?? []).slice(0, 200) })),
    // Schéma fusionné ; les anciens champs (proto, remoteName, remotePortId) sont conservés : contrat factsVersion 1 inchangé.
    neighbors: (net?.neighbors ?? mergeNeighbors({ lldp: ok(slow?.lldp), cdp: ok(slow?.cdp) })).map((n) => ({
      deviceKey: 'self', proto: n.protocols.includes('LLDP') ? 'lldp' : 'cdp', protocols: n.protocols, localPort: n.localPort,
      remoteName: n.remoteDeviceName, remotePortId: n.remotePort, remoteChassisId: n.remoteChassisId, remoteIp: n.remoteIp,
      deviceType: n.deviceType, platform: n.platform, nativeVlan: n.nativeVlan, poeW: n.powerDrawnWatts,
    })),
    tunnels: (s?.routing?.tunnels ?? []).filter((t) => t.destination).map((t) => ({ deviceKey: 'self', name: t.name, peerIp: t.destination, status: t.up ? 'up' : 'down' })),
  };
});

// ── DHCP / localisation ─────────────────────────────────────────────────────────────────────────
/** Inventaires de toutes les instances du module (dernier cycle persisté) ; `own` rafraîchi si périmé. */
async function allNetworks(ctx) {
  await fresh(ctx).catch(() => null);
  const own = await loadNetwork(ctx, ctx.instance.id);
  let docs = [];
  try { docs = await ctx.db.collection('network').find({ key: 'last' }).toArray(); } catch { /* base indisponible : instance courante seule */ }
  const by = new Map(docs.filter((d) => d.instanceId && d.value).map((d) => [String(d.instanceId), d.value]));
  if (own) by.set(String(ctx.instance.id), own);
  return [...by.entries()].map(([instanceId, net]) => ({ instanceId, net }));
}
const same = (a, b) => String(a ?? '').toLowerCase().replace(/[^0-9a-z.]/g, '') === String(b ?? '').toLowerCase().replace(/[^0-9a-z.]/g, '');

export const getDhcpLeases = (args, ctx) => guard(async () => {
  const nets = args.allInstances ? await allNetworks(ctx) : [{ instanceId: ctx.instance.id, net: (await fresh(ctx), await loadNetwork(ctx, ctx.instance.id)) }];
  const out = [];
  for (const { instanceId, net } of nets) {
    if (!net?.capabilities?.dhcpServer) continue;
    const leases = net.bindings
      .filter((b) => (!args.ip || b.ip === args.ip) && (!args.mac || same(b.mac, args.mac)) && (!args.hostname || String(b.hostname ?? '').toLowerCase().includes(String(args.hostname).toLowerCase()))
        && (!args.vlan || net.pools.some((p) => p.name === b.pool && p.vlan === args.vlan)))
      .slice(0, 300);
    out.push({ instanceId, device: net.deviceName, pools: net.pools.map((p) => ({ name: p.name, cidr: p.cidr, vlan: p.vlan, total: p.total, allocated: p.allocated, usagePct: p.usagePct, defaultRouter: p.defaultRouter, dns: p.dns })), conflicts: net.conflicts.length, leases });
  }
  return { devices: out, supported: out.length > 0 };
});

export const locateDevice = (args, ctx) => guard(async () => {
  const q = String(args.query ?? '').trim();
  if (!q) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  const hits = [];
  for (const { instanceId, net } of await allNetworks(ctx)) {
    for (const e of net.endpoints ?? []) {
      if (!(same(e.ip, q) || same(e.mac, q) || String(e.hostname ?? '').toLowerCase() === q.toLowerCase() || matchEndpoint(e, q))) continue;
      hits.push({ instanceId, device: net.deviceName, model: net.vendorModel, port: e.port, vlan: e.vlan, speedMbps: e.speedMbps, poe: e.poeW != null || e.poeOper ? { watts: e.poeW, oper: e.poeOper } : null, ip: e.ip, mac: e.mac, hostname: e.hostname, vendor: e.vendor, neighbor: e.neighbor, dhcp: e.dhcp, exact: same(e.ip, q) || same(e.mac, q) || String(e.hostname ?? '').toLowerCase() === q.toLowerCase() });
    }
  }
  hits.sort((a, b) => (b.exact - a.exact) || (!!b.port - !!a.port));
  return { query: q, found: hits.length > 0, matches: hits.slice(0, 20) };
});

export const createDhcpReservation = (args, ctx) => guard(async () => {
  const r = await A.dhcpReserve(ctx.instance, ctx, { ip: args.ipAddress, mac: args.macAddress, hostname: args.hostname, save: args.save === true }, { signal: ctx.signal });
  await audit(ctx, ctx.instance, 'dhcp-reserve', `${args.ipAddress}`, 'ok', 'mcp');
  return r;
});

// ── Voisins LLDP / CDP ──────────────────────────────────────────────────────────────────────────
export const getNeighbors = (args, ctx) => guard(async () => {
  const nets = args.allInstances ? await allNetworks(ctx) : [{ instanceId: ctx.instance.id, net: (await fresh(ctx), await loadNetwork(ctx, ctx.instance.id)) }];
  const port = args.port ? shortName(args.port) : null; let total = 0;
  const devices = [];
  for (const { instanceId, net } of nets) {
    if (!net?.capabilities?.lldp && !net?.capabilities?.cdp) continue;
    const neighbors = (net.neighbors ?? []).filter((n) => (!args.protocol || n.protocols.includes(args.protocol)) && (!args.deviceType || n.deviceType === args.deviceType) && (!port || shortName(n.localPort) === port)).slice(0, 200);
    total += neighbors.length;
    devices.push({ instanceId, device: net.deviceName, model: net.vendorModel, capabilities: { lldp: !!net.capabilities.lldp, cdp: !!net.capabilities.cdp }, uplinkPorts: net.uplinkPorts ?? [], neighbors });
  }
  return { devices: devices.slice(0, 50), total, supported: devices.length > 0 };
});

export const tracePhysicalPath = (args, ctx) => guard(async () => {
  const q = String(args.target ?? '').trim();
  if (q.length < 2) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  const nets = await allNetworks(ctx);
  const hits = [];
  for (const { instanceId, net } of nets) {
    for (const e of net.endpoints ?? []) {
      if (!e.port || !(same(e.ip, q) || same(e.mac, q) || String(e.hostname ?? '').toLowerCase() === q.toLowerCase())) continue;
      hits.push({ instanceId, port: e.port, vlan: e.vlan, ip: e.ip, mac: e.mac, hostname: e.hostname, vendor: e.vendor, speedMbps: e.speedMbps, poe: e.poeW != null || e.poeOper ? { watts: e.poeW, oper: e.poeOper } : null });
    }
  }
  if (!hits.length) return { target: q, found: false, hops: [], links: [], complete: false };
  const r = buildPath(nets, hits[0]);
  return { target: q, found: true, ambiguous: hits.length > 1, ...r };
});
