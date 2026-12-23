// Parseurs DHCP / ARP partagés par les pilotes CLI. Tolérants : une ligne illisible est ignorée, jamais une exception.
import { clean, normMac } from './common.js';
import { shortName } from '../validate.js';

const lines = (s) => clean(s).split('\n');
const IP = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/;
const ipv4 = (s) => { const m = IP.exec(String(s ?? '')); return m && m[1].split('.').every((o) => Number(o) <= 255) ? m[1] : null; };
const ipNum = (ip) => ip.split('.').reduce((a, o) => (a * 256) + Number(o), 0);
const and = (a, b) => (a & b) >>> 0; // entier non signé
const numIp = (n) => [24, 16, 8, 0].map((sh) => Math.floor(n / 2 ** sh) % 256).join('.');
const maskBits = (mask) => ipNum(mask).toString(2).replace(/0/g, '').length;
const bitsMask = (b) => numIp(b === 0 ? 0 : (2 ** 32 - 2 ** (32 - b)));
const hostCount = (bits) => (bits >= 31 ? 2 ** (32 - bits) : 2 ** (32 - bits) - 2);

/** Identifiant client DHCP (`0100.1122.3344.55`, `01:00:11:…`, `aabb.ccdd.eeff`) → MAC `aa:bb:cc:dd:ee:ff` ; null si ce n'est pas une MAC (ex. client-id ASCII). */
export function clientIdToMac(raw) {
  const s = String(raw ?? '').trim();
  if (!/^[0-9a-f]{2}([:.\-]?[0-9a-f]{2})+$/i.test(s.replace(/\./g, ''))) return null;
  const h = s.toLowerCase().replace(/[^0-9a-f]/g, '');
  if (h.length === 12) return normMac(h);
  if (h.length === 14 && h.startsWith('01')) return normMac(h.slice(2)); // type de média 01 = Ethernet
  return null;
}

/** Durée restante (s) depuis une date d'expiration : renvoie { expires: ISO|null, infinite }. */
function parseExpiry(txt) {
  const t = String(txt ?? '').trim();
  if (!t || /^infinite$/i.test(t)) return { expires: null, infinite: /^infinite$/i.test(t) };
  const d = new Date(`${t.replace(/\s+(AM|PM)$/i, ' $1')} UTC`);
  return { expires: Number.isNaN(d.getTime()) ? null : d.toISOString(), infinite: false };
}

/** Identifiant client DUID (`ff` + IAID + DUID-LLT / DUID-LL Ethernet) : la MAC en forme les 6 derniers octets. */
function duidToMac(raw) {
  const h = raw.toLowerCase().replace(/[^0-9a-f]/g, '');
  return /^ff[0-9a-f]{8}000[13]0001(?:[0-9a-f]{8})?[0-9a-f]{12}$/.test(h) ? normMac(h.slice(-12)) : null;
}

/**
 * `show ip dhcp binding` (IOS / SBX) : IP, identifiant client, expiration, type (Automatic|Manual|Dynamic|Static), état.
 * Les colonnes longues se replient sur les lignes suivantes (heure, fin de l'identifiant, « allocat » + « ed »).
 * Les baux expirés ou refusés (conflit) sont écartés : ils ne désignent aucun appareil présent.
 */
export function parseDhcpBindings(out, { max = 4000 } = {}) {
  const raw = [];
  let cur = null;
  for (const l of lines(out)) {
    const m = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+(\S+)\s+(.*?)\s*\b(Automatic|Manual|Dynamic|Static)\b\s*(\S*)/i.exec(l);
    if (m) {
      cur = ipv4(m[1]) ? { ip: m[1], id: m[2], expiry: m[3], type: m[4], state: m[5] ?? '' } : null;
      if (cur) raw.push(cur);
      continue;
    }
    if (!cur) continue;
    const toks = l.trim().split(/\s+/).filter(Boolean);
    // Une ligne qui n'est pas la suite d'un repli (invite, titre, ligne vide) termine le bail.
    if (!toks.length || !toks.every((t) => /^[0-9a-f.:]+$/i.test(t))) { cur = null; continue; }
    for (const t of toks) {
      if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(t)) cur.expiry += ` ${t}`;
      else if ((t === 'ed' && /^allocat$/i.test(cur.state)) || (t === 'd' && /^decline$/i.test(cur.state))) cur.state += t;
      else cur.id += t;
    }
  }
  const rows = [];
  for (const b of raw) {
    if (/^(expired|declin)/i.test(b.state)) continue;
    const exp = parseExpiry(b.expiry);
    rows.push({
      ip: b.ip, mac: clientIdToMac(b.id) ?? duidToMac(b.id), clientId: b.id.slice(0, 64), hostname: null,
      type: /manual|static/i.test(b.type) ? 'manual' : 'automatic', expires: exp.expires, infinite: exp.infinite, pool: null,
    });
    if (rows.length >= max) break;
  }
  return rows;
}

/** `show ip dhcp conflict` : IP, méthode de détection, date. */
export function parseDhcpConflicts(out) {
  const rows = [];
  for (const l of lines(out)) {
    const m = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+(Ping|Gratuitous ARP|ARP|\S+(?: \S+)?)\s{2,}(.*)$/i.exec(l) ?? /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+(\S+)\s*(.*)$/.exec(l);
    if (!m || !ipv4(m[1])) continue;
    rows.push({ ip: m[1], method: m[2].trim().slice(0, 32), detectedAt: m[3]?.trim().slice(0, 40) || null });
    if (rows.length >= 500) break;
  }
  return rows;
}

/** `show ip dhcp pool` (IOS) : statistiques par pool — { name, total, leased, excluded }. */
export function parseDhcpPoolStats(out) {
  const res = []; let cur = null;
  for (const l of lines(out)) {
    const h = /^Pool\s+(\S+)\s*:/i.exec(l);
    if (h) { cur = { name: h[1], total: null, leased: null, excluded: null }; res.push(cur); continue; }
    if (!cur) continue;
    let m;
    if ((m = /Total addresses\s*:\s*(\d+)/i.exec(l))) cur.total = Number(m[1]);
    else if ((m = /Leased addresses\s*:\s*(\d+)/i.exec(l))) cur.leased = Number(m[1]);
    else if ((m = /Excluded addresses\s*:\s*(\d+)/i.exec(l))) cur.excluded = Number(m[1]);
  }
  return res;
}

const secsOf = (d, h, m) => ((Number(d) || 0) * 86400) + ((Number(h) || 0) * 3600) + ((Number(m) || 0) * 60);

/** Sous-commandes d'un bloc `ip dhcp pool` : la running-config SBX ne les indente pas forcément. */
const POOL_LINE = /^(?:network|address|host|hardware-address|client-identifier|client-name|default-router|default-gateway|dns-server|domain-name|lease|next-server|bootfile|option|netbios-name-server|netbios-node-type|time-server)\b/i;

/**
 * Configuration DHCP depuis la running-config (IOS « ip dhcp pool X » / SBX « ip dhcp pool network X ») :
 * pools d'adresses, réservations (host + hardware-address / client-identifier), plages exclues.
 */
export function parseDhcpConfig(out) {
  const pools = []; const reservations = []; const excluded = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    if (cur.host && cur.mac) reservations.push({ ip: cur.host, mac: cur.mac, hostname: cur.clientName ?? cur.name, pool: cur.name, mask: cur.hostMask ?? null });
    else if (cur.network || cur.low) pools.push({ name: cur.name, network: cur.network ?? null, mask: cur.mask ?? null, low: cur.low ?? null, high: cur.high ?? null, defaultRouter: cur.router ?? null, dns: cur.dns ?? [], leaseSec: cur.leaseSec ?? null, domain: cur.domain ?? null });
    cur = null;
  };
  for (const raw of lines(out)) {
    const l = raw.trim();
    let m;
    if ((m = /^ip dhcp excluded-address\s+(\S+)(?:\s+(\S+))?/i.exec(l))) { if (ipv4(m[1])) excluded.push({ from: m[1], to: ipv4(m[2]) ?? m[1] }); continue; }
    if ((m = /^ip dhcp pool\s+(?:network\s+|host\s+)?(\S+)/i.exec(l))) { flush(); cur = { name: m[1].slice(0, 64) }; continue; }
    if (/^ip dhcp host\s+(\S+)/i.test(l)) { flush(); cur = { name: /^ip dhcp host\s+(\S+)/i.exec(l)[1].slice(0, 64) }; continue; }
    if (!cur) continue;
    // Fin de bloc : `exit`, `!`, ou ligne non indentée qui n'est pas une sous-commande de pool.
    if (/^(exit|!)/.test(l) || (/^\S/.test(raw) && !POOL_LINE.test(l))) { flush(); continue; }
    if ((m = /^network\s+(\d{1,3}(?:\.\d{1,3}){3})(?:\s+(\d{1,3}(?:\.\d{1,3}){3})|\/(\d{1,2}))?/i.exec(l))) { cur.network = m[1]; cur.mask = m[2] ?? (m[3] ? bitsMask(Number(m[3])) : '255.255.255.0'); }
    else if ((m = /^address\s+low\s+(\S+)\s+high\s+(\S+)(?:\s+(\S+))?/i.exec(l))) { // SBX
      cur.low = ipv4(m[1]); cur.high = ipv4(m[2]);
      const mk = m[3] && /^\/?\d{1,2}$/.test(m[3]) ? bitsMask(Number(m[3].replace('/', ''))) : ipv4(m[3]);
      cur.mask = mk ?? null; if (cur.low && cur.mask) cur.network = numIp(and(ipNum(cur.low), ipNum(cur.mask)));
    } else if ((m = /^address\s+(\d{1,3}(?:\.\d{1,3}){3})(?:\s+(\d{1,3}(?:\.\d{1,3}){3}|\/?\d{1,2}))?\s+(?:hardware-address|client-identifier|mac)\s+(\S+)/i.exec(l))) { // SBX réservation
      cur.host = m[1]; cur.mac = clientIdToMac(m[3]) ?? normMac(m[3]);
      cur.hostMask = !m[2] ? null : m[2].includes('.') ? ipv4(m[2]) : bitsMask(Number(m[2].replace('/', '')));
    }
    else if ((m = /^host\s+(\d{1,3}(?:\.\d{1,3}){3})(?:\s+(\S+))?/i.exec(l))) { cur.host = m[1]; cur.hostMask = ipv4(m[2]); }
    else if ((m = /^(?:hardware-address|client-identifier)\s+(\S+)/i.exec(l))) cur.mac = clientIdToMac(m[1]) ?? normMac(m[1]);
    else if ((m = /^client-name\s+(\S+)/i.exec(l))) cur.clientName = m[1].slice(0, 63);
    else if ((m = /^(?:default-router|default-gateway)\s+(\S+)/i.exec(l))) cur.router = ipv4(m[1]);
    else if ((m = /^dns-server\s+(.+)$/i.exec(l))) cur.dns = m[1].split(/[\s,]+/).map(ipv4).filter(Boolean).slice(0, 8);
    else if ((m = /^domain-name\s+(\S+)/i.exec(l))) cur.domain = m[1].slice(0, 80);
    else if ((m = /^lease\s+(infinite|\d+)(?:\s+(\d+))?(?:\s+(\d+))?/i.exec(l))) cur.leaseSec = /infinite/i.test(m[1]) ? null : secsOf(m[1], m[2], m[3]);
  }
  flush();
  return { pools, reservations, excluded };
}

/**
 * Fusionne config + statistiques + baux : { name, network, mask, cidr, vlan, defaultRouter, dns, leaseSec, total, allocated, usagePct, rangeLow, rangeHigh }.
 * `vlan` : déduit d'une interface L3 dont l'IP appartient au réseau (`ipBrief`), sinon null.
 */
export function buildDhcpPools({ config, stats = [], bindings = [], ipBrief = [] }) {
  const sBy = new Map(stats.map((s) => [s.name, s]));
  return (config?.pools ?? []).map((p) => {
    const bits = p.mask ? maskBits(p.mask) : null;
    const base = p.network && p.mask ? and(ipNum(p.network), ipNum(p.mask)) : null;
    const inNet = (ip) => base !== null && and(ipNum(ip), ipNum(p.mask)) === base;
    const st = sBy.get(p.name);
    const excl = (config.excluded ?? []).filter((e) => inNet(e.from)).reduce((a, e) => a + (ipNum(e.to) - ipNum(e.from) + 1), 0);
    const rangeTotal = p.low && p.high ? ipNum(p.high) - ipNum(p.low) + 1 : null;
    const total = st?.total ?? rangeTotal ?? (bits !== null ? Math.max(0, hostCount(bits) - excl) : null);
    const allocated = st?.leased ?? bindings.filter((b) => inNet(b.ip) && (!p.low || (ipNum(b.ip) >= ipNum(p.low) && ipNum(b.ip) <= ipNum(p.high)))).length;
    const l3 = ipBrief.find((r) => r.ip && inNet(r.ip));
    const vlanM = l3 ? /^vlan\s*(\d+)/i.exec(l3.name) : null;
    return {
      name: p.name, network: p.network, mask: p.mask, cidr: bits !== null && p.network ? `${p.network}/${bits}` : null,
      vlan: vlanM ? Number(vlanM[1]) : null, defaultRouter: p.defaultRouter, dns: p.dns ?? [], leaseSec: p.leaseSec, domain: p.domain ?? null,
      rangeLow: p.low ?? null, rangeHigh: p.high ?? null,
      total, allocated, usagePct: total ? Math.min(100, Math.round((allocated / total) * 100)) : null,
    };
  });
}

/** Associe chaque bail à son pool (réseau) et ajoute les réservations statiques absentes des baux actifs. */
export function mergeBindings({ bindings, config, pools }) {
  const poolOf = (ip) => pools.find((p) => p.network && p.mask && and(ipNum(ip), ipNum(p.mask)) === and(ipNum(p.network), ipNum(p.mask)))?.name ?? null;
  const resBy = new Map((config?.reservations ?? []).map((r) => [r.ip, r]));
  const out = bindings.map((b) => {
    const r = resBy.get(b.ip);
    return { ...b, pool: b.pool ?? poolOf(b.ip), hostname: b.hostname ?? r?.hostname ?? null, type: r ? 'manual' : b.type };
  });
  const have = new Set(out.map((b) => b.ip));
  for (const r of config?.reservations ?? []) if (!have.has(r.ip)) out.push({ ip: r.ip, mac: r.mac, clientId: null, hostname: r.hostname, type: 'manual', expires: null, infinite: true, pool: poolOf(r.ip) ?? r.pool, reservedOnly: true });
  return out;
}

/** `show ip arp` (IOS) / `show arp` (SBX) : IP + MAC + interface (+ type). Âge « - » ⇒ adresse propre de l'équipement. */
export function parseArp(out, { max = 4000 } = {}) {
  const rows = [];
  let vlanHdr = null;
  for (const l of lines(out)) {
    const vh = /^\s*VLAN\s+(\d+)\s*$/i.exec(l); if (vh) { vlanHdr = `vlan${vh[1]}`; continue; }
    const ip = IP.exec(l); const mac = /([0-9a-f]{2}[:-]){5}[0-9a-f]{2}|([0-9a-f]{4}\.){2}[0-9a-f]{4}/i.exec(l);
    if (!ip || !mac || !ipv4(ip[1])) continue;
    const m = normMac(mac[0]); if (!m || /incomplete/i.test(l)) continue;
    const toks = l.trim().split(/\s+/);
    const itf = toks.find((t) => /^(vlan\s*\d+|vl\d+|(?:gi|te|fa|eth|po|port-channel|lag|tw|fo)[a-z]*[\d/]+)$/i.test(t) && t !== ip[1]) ?? vlanHdr;
    const iface = /^vl(?:an)?\s*\d+$/i.test(itf ?? '') ? `vlan ${itf.replace(/\D/g, '')}` : itf ? shortName(itf) : null;
    rows.push({ ip: ip[1], mac: m, interface: iface, type: /static/i.test(l) ? 'static' : 'dynamic', self: /^\S+\s+\S+\s+-\s/.test(l.trim()) });
    if (rows.length >= max) break;
  }
  return rows;
}
