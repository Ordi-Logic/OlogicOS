import os from 'node:os';
import { ipToInt } from './ranges.js';

/** Sous-réseaux IPv4 directement attachés à cet hôte : [{ net, mask }] (entiers). Seuls ceux-là peuvent livrer une MAC (ARP = même segment L2). */
export function localSubnets(ifaces = os.networkInterfaces()) {
  const out = [];
  for (const list of Object.values(ifaces)) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const ip = ipToInt(a.address); const mask = ipToInt(a.netmask);
      if (ip !== null && mask !== null) out.push({ net: (ip & mask) >>> 0, mask });
    }
  }
  return out;
}

/** Raison de l'absence de MAC : `not-local-segment` (IP hors des sous-réseaux de l'hôte) ou `unresolved` (même segment, pas de réponse ARP). */
export function macReasonFor(ip, subnets = localSubnets()) {
  const n = ipToInt(ip);
  if (n === null) return null;
  return subnets.some((s) => ((n & s.mask) >>> 0) === s.net) ? 'unresolved' : 'not-local-segment';
}
