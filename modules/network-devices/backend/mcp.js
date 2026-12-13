// ctx.instance est résolu et autorisé par le cœur (secrets déchiffrés, jamais renvoyés).
// Les erreurs exposées sont des codes : aucun secret dans les messages.
import { collect } from './collect.js';
import { slowData } from './cli.js';
import * as A from './actions.js';
import { stateOf, loadLatest, audit } from './state.js';
import { shortName } from './validate.js';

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
  const status = s?.status === 'down' ? 'down' : s?.status === 'degraded' ? 'degraded' : s ? 'up' : 'unknown';
  return {
    factsVersion: 1, priority: 70, ts: Date.now(),
    devices: [{ key: 'self', role: model.deviceType === 'router' ? 'gateway' : 'switch', name: s?.identity?.sysName || ctx.instance.name, macs: own, ips: [...new Set(ips)], model: model.modelName ?? null, status }],
    ports: (s?.ports ?? []).map((p) => ({ deviceKey: 'self', name: p.name, speedMbps: p.speedMbps, status: p.state === 'up' ? 'up' : 'down', mode: p.role === 'uplink' ? 'trunk' : 'access', nativeVlan: p.vlan ?? null, allowedVlans: [], poeW: p.poe?.watts ?? null, rxBps: p.rxBps, txBps: p.txBps, learnedMacs: (byPort.get(shortName(p.name)) ?? []).slice(0, 200) })),
    neighbors: [...ok(slow?.lldp), ...ok(slow?.cdp)].map((n) => ({ deviceKey: 'self', ...n })),
    tunnels: (s?.routing?.tunnels ?? []).filter((t) => t.destination).map((t) => ({ deviceKey: 'self', name: t.name, peerIp: t.destination, status: t.up ? 'up' : 'down' })),
  };
});
