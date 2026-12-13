// Parseurs de sorties CLI partagés. Tous sont tolérants : une ligne illisible est ignorée, jamais une exception.
import { IFACE, shortName } from '../validate.js';

export const clean = (s) => String(s ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replaceAll('\r\n', '\n').replaceAll('\r', '');
const lines = (s) => clean(s).split('\n');

/** `gi1/0/1-4,gi1/0/9` ou `Gi1/0/1-3, Gi1/0/7` → noms individuels (forme courte). */
export function expandPorts(spec) {
  const out = [];
  for (const raw of String(spec ?? '').split(',')) {
    const part = raw.trim();
    if (!part || /^none$/i.test(part)) continue;
    const m = /^([A-Za-z]+[0-9/]*?)(\d+)(?:-(?:[A-Za-z]+[0-9/]*?)?(\d+))?$/.exec(part);
    if (!m) { if (IFACE.test(part)) out.push(shortName(part)); continue; }
    const [, pre, a, b] = m;
    const from = Number(a); const to = b === undefined ? from : Number(b);
    if (to < from || to - from > 128) continue;
    for (let i = from; i <= to; i++) out.push(shortName(`${pre}${i}`));
  }
  return out;
}

const speedOf = (tok) => {
  const m = /^(?:a-)?(\d+)(m|g)?(?:bps)?$/i.exec(tok ?? '');
  if (!m) return null;
  const n = Number(m[1]);
  return m[2]?.toLowerCase() === 'g' ? n * 1000 : n;
};

/** IOS `show interfaces status` (colonnes situées d'après l'en-tête ; le champ Name peut contenir des espaces). */
export function parseIosStatus(out) {
  const ls = lines(out);
  const h = ls.findIndex((l) => /^Port\s+.*Status\s+Vlan/i.test(l));
  if (h < 0) return [];
  const head = ls[h];
  const col = (n) => head.indexOf(n);
  const [cN, cS, cV, cD, cSp, cT] = ['Name', 'Status', 'Vlan', 'Duplex', 'Speed', 'Type'].map(col);
  const rows = [];
  for (const l of ls.slice(h + 1)) {
    if (!l.trim()) continue;
    const name = l.slice(0, cN).trim();
    if (!IFACE.test(name)) continue;
    const status = l.slice(cS, cV).trim().toLowerCase();
    const vlan = l.slice(cV, cD).trim();
    const speed = l.slice(cSp, cT < 0 ? undefined : cT).trim();
    rows.push({
      name: shortName(name), alias: l.slice(cN, cS).trim() || null,
      state: status === 'connected' ? 'up' : status === 'disabled' ? 'disabled' : 'down', rawStatus: status,
      vlan: /^\d+$/.test(vlan) ? Number(vlan) : null, vlanMode: /^\d+$/.test(vlan) ? 'access' : vlan || null,
      speedMbps: speedOf(speed.replace(/^a-/, '')), duplex: l.slice(cD, cSp).trim().replace(/^a-/, '') || null,
    });
  }
  return rows;
}

/** Tableau d'état générique (SBX / Omada) : un port par ligne, état repéré parmi les mots. */
export function parseTokenStatus(out) {
  const rows = [];
  for (const l of lines(out)) {
    const t = l.trim().split(/\s+/);
    if (!t[0] || !IFACE.test(t[0])) continue;
    const joined = ` ${l.toLowerCase()} `;
    let state = null;
    if (/\s(linkup|up|connected)\s/.test(joined)) state = 'up';
    else if (/\s(linkdown|down|notconnect|not present|inactive|err-disabled)\s/.test(joined)) state = 'down';
    if (/\s(disabled|admin-down|admin down)\s/.test(joined) && !state) state = 'disabled';
    if (!state) continue;
    const sp = t.slice(1).map(speedOf).find((v) => v);
    rows.push({ name: shortName(t[0]), state, speedMbps: state === 'up' ? sp ?? null : null, vlan: null, alias: null });
  }
  return rows;
}

/** Blocs `interface X` d'une running-config : shutdown, VLAN d'accès, description. */
export function parseRunningInterfaces(cfg) {
  const out = {};
  let cur = null;
  for (const raw of lines(cfg)) {
    const m = /^interface\s+(.+?)\s*$/.exec(raw);
    if (m) { const n = shortName(m[1].replace(/^(gigabitEthernet|ten-gigabitEthernet)\s+/i, (x) => x.trim()[0].toLowerCase() === 't' ? 'te' : 'gi')); cur = out[n] = { shutdown: false, accessVlan: null, description: null }; continue; }
    if (!cur) continue;
    if (/^\S/.test(raw) && !raw.startsWith('!') && !/^interface/.test(raw)) { if (/^(exit|end)\b/.test(raw)) cur = null; }
    const l = raw.trim();
    if (l === 'shutdown') cur.shutdown = true;
    let v;
    if ((v = /^switchport access vlan (\d+)$/.exec(l))) cur.accessVlan = Number(v[1]);
    else if ((v = /^switchport pvid (\d+)$/.exec(l))) cur.accessVlan = Number(v[1]);
    else if ((v = /^description (.+)$/.exec(l))) cur.description = v[1].slice(0, 80);
  }
  return out;
}

const MAC = /([0-9a-f]{2}[:-]){5}[0-9a-f]{2}|([0-9a-f]{4}\.){2}[0-9a-f]{4}/i;
export function normMac(m) {
  const h = String(m).toLowerCase().replace(/[^0-9a-f]/g, '');
  return h.length === 12 ? h.match(/../g).join(':') : null;
}
/** Table MAC (IOS / SBX / Omada : format commun « vlan mac type port » dans un ordre variable). */
export function parseMacTable(out, { max = 2000 } = {}) {
  const rows = [];
  for (const l of lines(out)) {
    const m = MAC.exec(l);
    if (!m) continue;
    const mac = normMac(m[0]);
    if (!mac) continue;
    const rest = (l.slice(0, m.index) + ' ' + l.slice(m.index + m[0].length)).trim().split(/\s+/);
    const vlan = rest.find((t) => /^\d{1,4}$/.test(t));
    const port = rest.find((t) => IFACE.test(t) && !/^(dynamic|static)$/i.test(t));
    const type = rest.find((t) => /^(dynamic|static|secure|self|permanent)/i.test(t));
    if (!port) continue;
    rows.push({ mac, vlan: vlan ? Number(vlan) : null, port: shortName(port), type: type ? type.toLowerCase() : 'dynamic' });
    if (rows.length >= max) break;
  }
  return rows;
}

/** IOS `show vlan brief` (lignes de continuation incluses). */
export function parseIosVlans(out) {
  const vlans = [];
  let cur = null;
  for (const l of lines(out)) {
    const m = /^(\d{1,4})\s+(\S+)\s+(active|act\/unsup|act\/lshut|suspend)\b\s*(.*)$/i.exec(l);
    if (m) { cur = { id: Number(m[1]), name: m[2], status: m[3].toLowerCase(), ports: expandPorts(m[4]) }; vlans.push(cur); continue; }
    if (cur && /^\s{10,}\S/.test(l) && !/^-+/.test(l.trim())) cur.ports.push(...expandPorts(l));
  }
  return vlans;
}

/** SBX / Omada `show vlan` : id, nom, ports tagués / non tagués (plages). */
export function parseSbxVlans(out) {
  const vlans = [];
  for (const l of lines(out)) {
    const m = /^\s*(\d{1,4})\s+(.*)$/.exec(l);
    if (!m) continue;
    const cells = m[2].trim().split(/\s{2,}/);
    if (cells.length < 2) continue;
    const portsCells = cells.filter((c) => /[A-Za-z]+\d/.test(c) && /[\d/-]/.test(c) && !/^\S+\s+\S+\s+\S+$/.test(c.trim()) || /^[A-Za-z]+[\d/,-]+$/.test(c));
    const name = cells[0] && !/^(gi|te|fa)\d/i.test(cells[0]) ? cells[0] : String(m[1]);
    const [tagged = '', untagged = ''] = portsCells.length >= 2 ? portsCells : portsCells.length === 1 ? ['', portsCells[0]] : [];
    vlans.push({ id: Number(m[1]), name, status: 'active', tagged: expandPorts(tagged), ports: expandPorts(untagged) });
  }
  return vlans;
}

/** `show ip interface brief` → [{ name, ip, status, protocol }]. */
export function parseIpBrief(out) {
  const rows = [];
  for (const l of lines(out)) {
    const t = l.trim().split(/\s+/);
    if (t.length < 6 || !IFACE.test(t[0].replace(/^(\D+)/, (x) => x.slice(0, 6))) && !/^[A-Za-z][A-Za-z-]+\d/.test(t[0])) continue;
    if (!/^(\d+\.\d+\.\d+\.\d+|unassigned)$/.test(t[1])) continue;
    const protocol = t[t.length - 1].toLowerCase();
    const status = t.slice(4, -1).join(' ').toLowerCase();
    rows.push({ name: t[0], short: shortName(t[0]), ip: t[1] === 'unassigned' ? null : t[1], status, protocol, up: status === 'up' && protocol === 'up' });
  }
  return rows;
}

/** `show ipv6 interface brief` → { name: { up, addresses[] } }. */
export function parseIp6Brief(out) {
  const res = {}; let cur = null;
  for (const l of lines(out)) {
    const h = /^(\S+)\s+\[([\w/ -]+)\]/.exec(l);
    if (h) { cur = res[shortName(h[1])] = { name: h[1], up: /^up\/up$/i.test(h[2].replace(/\s/g, '')), addresses: [] }; continue; }
    const a = /^\s+([0-9a-fA-F:]{3,45})\s*$/.exec(l);
    if (cur && a) cur.addresses.push(a[1].toLowerCase());
  }
  return res;
}

/** `show ip route` (IPv4). */
export function parseRoutes4(out, { max = 500 } = {}) {
  const routes = [];
  for (const l of lines(out)) {
    const m = /^\s*([A-Z][A-Z0-9*+%]*(?:\*)?(?:\s+[A-Z][A-Z0-9]?)?)\s+(\d+\.\d+\.\d+\.\d+(?:\/\d+)?)\s*(.*)$/.exec(l);
    if (!m) continue;
    const rest = m[3];
    const metric = /\[(\d+)\/(\d+)\]/.exec(rest);
    const via = /via\s+(\d+\.\d+\.\d+\.\d+)/.exec(rest);
    const direct = /directly connected,\s*(\S+)/.exec(rest);
    const iface = direct?.[1] ?? /,\s*([A-Za-z][A-Za-z-]*\d[\d/.]*)\s*$/.exec(rest)?.[1] ?? null;
    if (!via && !direct) continue;
    routes.push({ family: 4, code: m[1].replace(/\s+/g, ' '), prefix: m[2], distance: metric ? Number(metric[1]) : null, metric: metric ? Number(metric[2]) : null, nextHop: via?.[1] ?? null, iface, connected: !!direct });
    if (routes.length >= max) break;
  }
  return routes;
}

/** `show ipv6 route` : préfixe sur une ligne, `via` sur la suivante. */
export function parseRoutes6(out, { max = 500 } = {}) {
  const routes = []; let cur = null;
  for (const l of lines(out)) {
    const m = /^\s*([A-Z]{1,2}\*?)\s+([0-9a-fA-F:]+\/\d+)\s*(?:\[(\d+)\/(\d+)\])?/.exec(l);
    if (m) { cur = { family: 6, code: m[1], prefix: m[2].toLowerCase(), distance: m[3] ? Number(m[3]) : null, metric: m[4] ? Number(m[4]) : null, nextHop: null, iface: null, connected: false }; routes.push(cur); if (routes.length >= max) break; continue; }
    const v = /^\s+via\s+([^,\s]+)(?:,\s*(.*))?/.exec(l);
    if (cur && v) {
      if (/^[0-9a-fA-F:]+$/.test(v[1]) && v[1].includes(':')) cur.nextHop = v[1].toLowerCase(); else cur.iface = v[1];
      if (/directly connected/i.test(v[2] ?? '')) cur.connected = true;
    }
  }
  return routes;
}

/** `show interfaces TunnelN` → { mode, source, destination }. */
export function parseTunnel(out) {
  const t = clean(out);
  return {
    source: /Tunnel source\s+(\S+)/.exec(t)?.[1] ?? null, destination: /destination\s+([0-9a-fA-F.:]+)/.exec(t)?.[1] ?? null,
    mode: /Tunnel (?:protocol\/transport|protocol)\s+([^\n,]+)/.exec(t)?.[1]?.trim() ?? null,
    up: /line protocol is up/i.test(t),
  };
}

/** `show ip nat statistics`. */
export function parseNat(out) {
  const t = clean(out);
  const n = (re) => { const m = re.exec(t); return m ? Number(m[1]) : null; };
  return { active: n(/Total active translations:\s*(\d+)/i), hits: n(/Hits:\s*(\d+)/i), misses: n(/Misses:\s*(\d+)/i) };
}

/** `show power inline` : budget (W) + consommation, et par port. */
export function parsePoe(out) {
  const t = clean(out);
  const avail = /Available:\s*([\d.]+)/i.exec(t) ?? /Nominal Power:\s*([\d.]+)/i.exec(t);
  const used = /Used:\s*([\d.]+)/i.exec(t) ?? /Consumed Power:\s*([\d.]+)/i.exec(t);
  const ports = {};
  for (const l of lines(out)) {
    const m = /^(\S+)\s+(auto|never|static|off|on)\s+(on|off|faulty|power-deny|\S+)\s+([\d.]+)\s/i.exec(l);
    if (m && IFACE.test(m[1])) ports[shortName(m[1])] = { admin: m[2].toLowerCase(), oper: m[3].toLowerCase(), watts: Number(m[4]) };
  }
  return { budgetWatts: avail ? Number(avail[1]) : null, usedWatts: used ? Number(used[1]) : null, ports };
}

/** Voisins LLDP (`show lldp neighbors detail`, format IOS) : un bloc par voisin, séparé par une ligne de tirets. */
export function parseLldpDetail(out) {
  const res = [];
  for (const block of String(out ?? '').split(/^-{10,}\s*$/m)) {
    const local = /Local Intf:\s*(\S+)/i.exec(block); if (!local) continue;
    const chassis = /Chassis id:\s*(\S+)/i.exec(block);
    const portId = /^Port id:\s*(.+)$/im.exec(block);
    const name = /System Name:\s*(.+)$/im.exec(block);
    const ip = /(?:Management Addresses:[\s\S]*?)IP:\s*(\d{1,3}(?:\.\d{1,3}){3})/i.exec(block);
    res.push({ proto: 'lldp', localPort: shortName(local[1]), remoteChassisId: normMac(chassis?.[1]) ?? chassis?.[1] ?? null, remotePortId: portId?.[1].trim().slice(0, 40) ?? null, remoteName: name?.[1].trim().slice(0, 80) ?? null, remoteIp: ip?.[1] ?? null });
    if (res.length >= 200) break;
  }
  return res;
}

/** Voisins CDP (`show cdp neighbors detail`, format IOS). */
export function parseCdpDetail(out) {
  const res = [];
  for (const block of String(out ?? '').split(/^-{10,}\s*$/m)) {
    const dev = /Device ID:\s*(.+)$/im.exec(block); const itf = /Interface:\s*([^,\s]+)/i.exec(block); if (!dev || !itf) continue;
    const port = /Port ID \(outgoing port\):\s*(.+)$/im.exec(block);
    const ip = /IP(?:v4)? address:\s*(\d{1,3}(?:\.\d{1,3}){3})/i.exec(block);
    res.push({ proto: 'cdp', localPort: shortName(itf[1]), remoteChassisId: null, remotePortId: port?.[1].trim().slice(0, 40) ?? null, remoteName: dev[1].trim().slice(0, 80), remoteIp: ip?.[1] ?? null });
    if (res.length >= 200) break;
  }
  return res;
}
