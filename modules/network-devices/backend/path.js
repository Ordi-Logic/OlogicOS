// Chemin physique de bout en bout (hôte → switches → routeur) à partir des inventaires `network` de toutes les instances
// (voisins LLDP/CDP fusionnés + hôtes résolus). Fonctions PURES : aucune E/S, sortie bornée, anti-boucle.
import { INFRA_TYPES } from './neighbors.js';

const MAX_DEPTH = 16;
const base = (n) => String(n ?? '').trim().toLowerCase().split('.')[0];
const same = (a, b) => String(a ?? '').toLowerCase().replace(/[^0-9a-z.]/g, '') === String(b ?? '').toLowerCase().replace(/[^0-9a-z.]/g, '');

/** Instance supervisée correspondant à un voisin (nom court, IP de gestion ou nom d'hôte configuré). */
export function findMonitored(nets, n) {
  return nets.find(({ net }) => {
    const id = net.identity ?? {};
    return (n.remoteDeviceName && (base(n.remoteDeviceName) === base(net.deviceName) || base(n.remoteDeviceName) === base(id.name)))
      || (n.remoteIp && (same(n.remoteIp, id.host) || (id.ips ?? []).includes(n.remoteIp)));
  }) ?? null;
}

/**
 * @param {{ instanceId: string, net: object }[]} nets
 * @param {object} hit endpoint localisé : { instanceId, port, vlan, ip, mac, hostname, speedMbps, poe }
 * @returns {{ complete: boolean, hops: object[], links: object[] }}
 */
export function tracePhysicalPath(nets, hit) {
  const byId = new Map(nets.map((x) => [String(x.instanceId), x]));
  const nodeOfNet = (x) => `i:${x.instanceId}`;
  const adj = new Map(); const info = new Map();
  const edge = (a, b, aPort, bPort, protocols) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push({ to: b, aPort, bPort, protocols }); };
  for (const x of nets) info.set(nodeOfNet(x), { kind: 'device', instanceId: x.instanceId, device: x.net.deviceName, model: x.net.vendorModel ?? null, deviceType: x.net.identity?.deviceType ?? null, monitored: true });
  for (const x of nets) {
    for (const n of x.net.neighbors ?? []) {
      if (!INFRA_TYPES.has(n.deviceType)) continue;
      const peer = findMonitored(nets, n);
      const to = peer ? nodeOfNet(peer) : `n:${base(n.remoteDeviceName) || n.remoteIp || n.remoteChassisId}`;
      if (!peer) info.set(to, { kind: 'device', instanceId: null, device: n.remoteDeviceName ?? n.remoteIp ?? n.remoteChassisId, model: n.platform ?? null, deviceType: n.deviceType, monitored: false, ip: n.remoteIp });
      const from = nodeOfNet(x);
      if (to === from) continue;
      edge(from, to, n.localPort, n.remotePort, n.protocols);
      if (peer) edge(to, from, n.remotePort ?? null, n.localPort, n.protocols); // lien vu d'un seul côté : rendu bidirectionnel
    }
  }
  const start = byId.get(String(hit.instanceId)); if (!start) return { complete: false, hops: [], links: [] };
  const s = nodeOfNet(start);
  const isGoal = (id) => info.get(id)?.deviceType === 'router';
  // BFS vers le routeur le plus proche
  const prev = new Map([[s, null]]); const depth = new Map([[s, 0]]); const queue = [s]; let goal = isGoal(s) ? s : null;
  while (queue.length && !goal) {
    const cur = queue.shift(); if ((depth.get(cur) ?? 0) >= MAX_DEPTH) continue;
    for (const e of adj.get(cur) ?? []) {
      if (prev.has(e.to)) continue;
      prev.set(e.to, { from: cur, e }); depth.set(e.to, depth.get(cur) + 1); queue.push(e.to);
      if (isGoal(e.to)) { goal = e.to; break; }
    }
  }
  const chain = []; for (let c = goal ?? s; c; c = prev.get(c)?.from ?? null) chain.unshift(c);
  const hops = [{ kind: 'endpoint', ip: hit.ip ?? null, mac: hit.mac ?? null, hostname: hit.hostname ?? null, vendor: hit.vendor ?? null }]; const links = [];
  chain.forEach((id, i) => {
    const step = prev.get(id)?.e; const next = prev.get(chain[i + 1])?.e;
    const h = { ...info.get(id), inPort: i === 0 ? hit.port ?? null : step?.bPort ?? null, outPort: next?.aPort ?? null };
    if (i === 0) { h.vlan = hit.vlan ?? null; h.speedMbps = hit.speedMbps ?? null; h.poe = hit.poe ?? null; }
    hops.push(h);
    if (i === 0) links.push({ from: 'endpoint', fromPort: null, to: h.device, toPort: h.inPort, protocols: [] });
    if (next) links.push({ from: info.get(id).device, fromPort: next.aPort, to: info.get(chain[i + 1]).device, toPort: next.bPort, protocols: next.protocols });
  });
  return { complete: !!goal, hops, links };
}
