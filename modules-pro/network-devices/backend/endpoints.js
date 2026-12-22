// Corrélation Port ↔ MAC ↔ IP ↔ Hostname (fonctions PURES, indépendantes du constructeur).
// Entrées : table MAC (par port), ARP, baux DHCP, état des ports, voisins LLDP/CDP. Sortie : `resolvedEndpoints[]`.
import { lookupVendor } from './oui.js';
import { shortName } from './validate.js';
import { INFRA_TYPES } from './neighbors.js';

const MAX = 2000;
const TRUNK_MACS = 64; // au-delà, un port « apprend » trop d'adresses pour être un port d'accès final
const NEIGHBOR_MACS = 3; // port avec voisin non-infrastructure (AP, hyperviseur…) et plus de MAC que cela ⇒ lien inter-équipements

const vlanOfIface = (itf) => { const m = /^vlan\s*(\d+)$/i.exec(itf ?? ''); return m ? Number(m[1]) : null; };

/**
 * @param {{ macs?: object[], arp?: object[], bindings?: object[], ports?: object[], neighbors?: object[] }} d
 * Un port portant un voisin LLDP/CDP de type switch|router est TOUJOURS un port d'infrastructure (uplink / inter-switch) : ses MAC ne sont jamais attribuées à ce port.
 * @returns {{ endpoints: object[], excludedPorts: string[], uplinkPorts: object[] }}
 */
export function resolveEndpoints({ macs = [], arp = [], bindings = [], ports = [], neighbors = [] }) {
  const portBy = new Map(ports.map((p) => [shortName(p.name), p]));
  const nbBy = new Map();
  for (const n of neighbors) { const k = shortName(n.localPort); if (!nbBy.has(k) || (INFRA_TYPES.has(n.deviceType) && !INFRA_TYPES.has(nbBy.get(k).deviceType))) nbBy.set(k, n); }
  const nbName = (n) => n?.remoteDeviceName ?? n?.remoteName ?? null;
  const infra = (k) => INFRA_TYPES.has(nbBy.get(k)?.deviceType);
  const arpBy = new Map(); // mac -> [entries]
  for (const a of arp) { if (!a.mac || a.self) continue; if (!arpBy.has(a.mac)) arpBy.set(a.mac, []); arpBy.get(a.mac).push(a); }
  const bindBy = new Map(); // mac -> binding (le plus récent en dernier)
  for (const b of bindings) if (b.mac) bindBy.set(b.mac, b);

  const perPort = new Map();
  for (const m of macs) if (m.type !== 'self') { const k = shortName(m.port); perPort.set(k, (perPort.get(k) ?? 0) + 1); }
  const excluded = new Set();
  for (const [k, n] of perPort) {
    const p = portBy.get(k);
    if (p && (p.role === 'uplink' || p.role === 'wan-routed')) excluded.add(k);
    else if (n > TRUNK_MACS || infra(k) || (nbBy.has(k) && n > NEIGHBOR_MACS)) excluded.add(k);
  }
  const uplinkPorts = [];
  for (const [k, n] of nbBy) if (infra(k)) { excluded.add(k); uplinkPorts.push({ port: k, neighbor: nbName(n), remotePort: n.remotePort ?? n.remotePortId ?? null, deviceType: n.deviceType, protocols: n.protocols ?? [n.proto?.toUpperCase()].filter(Boolean) }); }

  const out = []; const seen = new Set();
  const build = (mac, extra) => {
    const a = (arpBy.get(mac) ?? []).sort((x, y) => (vlanOfIface(y.interface) === extra.vlan) - (vlanOfIface(x.interface) === extra.vlan))[0];
    const b = bindBy.get(mac);
    const ip = a?.ip ?? b?.ip ?? null;
    const p = extra.port ? portBy.get(shortName(extra.port)) : null;
    const { vendor, randomized } = lookupVendor(mac);
    return {
      mac, ip, hostname: b?.hostname ?? null, vendor, randomizedMac: randomized,
      port: extra.port ?? null, vlan: extra.vlan ?? vlanOfIface(a?.interface) ?? p?.vlan ?? null,
      speedMbps: p?.speedMbps ?? null, portState: p?.state ?? null, poeW: p?.poe?.watts ?? null, poeOper: p?.poe?.oper ?? null,
      neighbor: extra.port ? nbName(nbBy.get(shortName(extra.port))) : null,
      dhcp: b ? { type: b.type, expires: b.expires ?? null, infinite: !!b.infinite, pool: b.pool ?? null } : null,
      sources: [extra.port ? 'mac-table' : null, a ? 'arp' : null, b ? 'dhcp' : null].filter(Boolean),
    };
  };
  for (const m of macs) {
    if (m.type === 'self' || excluded.has(shortName(m.port)) || seen.has(m.mac)) continue;
    seen.add(m.mac); out.push(build(m.mac, { port: m.port, vlan: m.vlan }));
    if (out.length >= MAX) break;
  }
  // Hôtes connus par ARP / DHCP mais non appris sur un port local (derrière un autre équipement) : conservés sans port.
  for (const mac of new Set([...arpBy.keys(), ...bindBy.keys()])) {
    if (seen.has(mac) || out.length >= MAX) continue;
    seen.add(mac); out.push(build(mac, { port: null, vlan: null }));
  }
  return { endpoints: out, excludedPorts: [...excluded].sort(), uplinkPorts: uplinkPorts.sort((a, b) => a.port.localeCompare(b.port, 'en', { numeric: true })) };
}

/** Recherche texte (IP, MAC, hostname, constructeur, port) : insensible à la casse et au format de MAC. */
export function matchEndpoint(e, q) {
  const s = String(q ?? '').trim().toLowerCase();
  if (!s) return true;
  const hex = s.replace(/[^0-9a-f]/g, '');
  return [e.ip, e.hostname, e.vendor, e.port, e.pool, e.dhcp?.pool].some((v) => v && String(v).toLowerCase().includes(s))
    || (hex.length >= 4 && e.mac.replaceAll(':', '').includes(hex)) || String(e.vlan ?? '') === s;
}
