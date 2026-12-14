// Voisins LLDP / CDP : normalisation, classification et fusion (fonctions PURES, indépendantes du constructeur).
// Entrée : enregistrements « bruts » issus des parseurs CLI ou de SNMP, tous de la forme
//   { proto:'lldp'|'cdp', localPort, remoteChassisId, remotePortId, remoteName, remoteIp, platform?, systemDescription?,
//     capabilities?: string[], nativeVlan?, vlanId?, powerDrawnWatts? }
// Sortie : `discoveredNeighbors[]` fusionnés (un enregistrement par voisin et par port local).
import { shortName } from './validate.js';

const MAX = 200;
const clip = (s, n) => { const v = String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim(); return v ? v.slice(0, n) : null; };
const ipOk = (ip) => typeof ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip !== '0.0.0.0';
const macOf = (m) => { const h = String(m ?? '').toLowerCase().replace(/[^0-9a-f]/g, ''); return h.length === 12 ? h.match(/../g).join(':') : null; };

/** Jetons de capacité normalisés : router | bridge | wlan-ap | phone | station | repeater | docsis | other. */
export const CAPS = ['router', 'bridge', 'wlan-ap', 'phone', 'station', 'repeater', 'docsis', 'other'];
const LETTER = { B: 'bridge', R: 'router', W: 'wlan-ap', T: 'phone', S: 'station', H: 'station', O: 'other', P: 'repeater', r: 'repeater', C: 'docsis', D: 'docsis' };
const WORD = [
  [/^router$/i, 'router'], [/^(?:trans-?bridge|source-?route-?bridge|bridge|switch)$/i, 'bridge'], [/^(?:wlan|wireless)$/i, 'wlan-ap'],
  [/^(?:telephone|phone)$/i, 'phone'], [/^(?:station|host)$/i, 'station'], [/^repeater$/i, 'repeater'], [/^docsis$/i, 'docsis'], [/^other$/i, 'other'],
];
/** `B,R` (lettres IOS / SBX) ou `Router Trans-Bridge` / `Bridge, Router` (mots) → jetons normalisés (dédupliqués, ordre stable). */
export function capTokens(s) {
  const out = new Set();
  for (const t of String(s ?? '').split(/[\s,;]+/)) {
    if (!t) continue;
    const k = t.length === 1 ? LETTER[t] : WORD.find(([re]) => re.test(t))?.[1];
    if (k) out.add(k);
  }
  return CAPS.filter((c) => out.has(c));
}

const AP_HINT = /\b(?:AIR-?(?:AP|CAP|LAP)|Aironet|C91\d\d|CW91\d\d|AP\d{3,4}|access\s*point|unifi\s*ap|U6-|UAP|EAP\d{3}|Omada\s*AP|wlan)/i;
const PHONE_HINT = /\b(?:phone|SEP[0-9A-F]{12}|CP-\d{4}|Polycom|Yealink|Grandstream|Mitel|Avaya|SIP)\b/i;
const SERVER_HINT = /\b(?:lldpd|proxmox|pve|esxi|vmware|linux|debian|ubuntu|centos|rocky|truenas|freebsd|windows|hyper-v|kvm|xen)\b/i;
const ROUTER_HINT = /\b(?:ISR|ASR|C1[0-9]{3}|C8[0-9]{2}|CSR|router|routeros|mikrotik|edgerouter|pfsense|opnsense|fortigate)\b/i;

/** Type d'équipement normalisé : switch | router | ap | phone | server | unknown. */
export function classifyDeviceType({ capabilities = [], platform = '', systemDescription = '', name = '' } = {}) {
  const txt = `${platform} ${systemDescription} ${name}`;
  const caps = new Set(capabilities);
  if (caps.has('wlan-ap') || AP_HINT.test(`${platform} ${systemDescription}`)) return 'ap';
  if (caps.has('phone') || PHONE_HINT.test(platform) || PHONE_HINT.test(String(name))) return 'phone';
  if (SERVER_HINT.test(txt) && !ROUTER_HINT.test(platform)) return 'server';
  if (caps.has('router') && (!caps.has('bridge') || ROUTER_HINT.test(txt))) return 'router';
  if (caps.has('bridge')) return 'switch';
  if (caps.has('router')) return 'router';
  if (ROUTER_HINT.test(platform)) return 'router';
  if (caps.has('station')) return 'server';
  return 'unknown';
}

const baseName = (n) => String(n ?? '').trim().toLowerCase().split('.')[0];
const MACLIKE = /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$|^(?:[0-9a-f]{4}\.){2}[0-9a-f]{4}$/i;

const normRaw = (r) => ({
  proto: r.proto === 'cdp' ? 'cdp' : 'lldp',
  localPort: shortName(r.localPort),
  chassis: macOf(r.remoteChassisId) ?? clip(r.remoteChassisId, 64),
  port: clip(r.remotePortId ?? r.remotePort, 64),
  name: clip(r.remoteName ?? r.remoteDeviceName, 80),
  ip: ipOk(r.remoteIp) ? r.remoteIp : null,
  platform: clip(r.platform, 80),
  descr: clip(r.systemDescription, 200),
  caps: Array.isArray(r.capabilities) ? r.capabilities.filter((c) => CAPS.includes(c)) : [],
  nativeVlan: Number.isInteger(r.nativeVlan) && r.nativeVlan > 0 && r.nativeVlan < 4095 ? r.nativeVlan : null,
  vlanId: Number.isInteger(r.vlanId) && r.vlanId > 0 && r.vlanId < 4095 ? r.vlanId : null,
  watts: Number.isFinite(r.powerDrawnWatts) && r.powerDrawnWatts >= 0 ? Math.round(r.powerDrawnWatts * 10) / 10 : null,
});

const sameIdentity = (a, b) => (a.chassisMac && a.chassisMac === b.chassisMac)
  || (a.name && b.name && baseName(a.name) === baseName(b.name))
  || (a.ip && a.ip === b.ip);
const ipConflict = (a, b) => a.ip && b.ip && a.ip !== b.ip;

function absorb(e, r) {
  e.protos.add(r.proto);
  const mac = macOf(r.chassis);
  if (r.proto === 'lldp') { // LLDP prime : châssis, ID de port, description système
    e.chassis ??= r.chassis; e.chassisMac ??= mac; e.name = r.name ?? e.name; e.descr = r.descr ?? e.descr;
    if (r.port && (!MACLIKE.test(r.port) || !e.port)) e.port = r.port;
  } else { // CDP prime : plateforme, IP, VLAN natif, PoE ; l'ID de port CDP est le nom d'interface (fiable)
    e.name ??= r.name; e.port = r.port ?? e.port; e.platform = r.platform ?? e.platform;
    if (r.chassis && !e.chassis) { e.chassis = r.chassis; e.chassisMac ??= mac; }
  }
  e.ip = (r.proto === 'cdp' ? r.ip ?? e.ip : e.ip ?? r.ip);
  e.platform ??= r.platform; e.descr ??= r.descr; e.name ??= r.name; e.port ??= r.port;
  for (const c of r.caps) e.caps.add(c);
  e.nativeVlan ??= r.nativeVlan; e.vlanId ??= r.vlanId; e.watts ??= r.watts;
  return e;
}
const fresh = (r) => ({ localPort: r.localPort, protos: new Set(), caps: new Set(), chassis: null, chassisMac: null, name: null, port: null, ip: null, platform: null, descr: null, nativeVlan: null, vlanId: null, watts: null });

/**
 * Fusionne LLDP + CDP (+ SNMP) : un enregistrement par voisin et par port local.
 * Deux entrées d'un même port sont fusionnées si elles partagent le châssis, le nom court ou l'IP ; à défaut, si un port
 * n'a qu'un LLDP et qu'un CDP sans IP contradictoires (ex. nom CDP = numéro de série, nom LLDP = sysName).
 */
export function mergeNeighbors({ lldp = [], cdp = [], snmp = [] } = {}) {
  const raws = [...lldp, ...snmp.filter((r) => r.proto !== 'cdp'), ...cdp, ...snmp.filter((r) => r.proto === 'cdp')].map(normRaw).filter((r) => r.localPort);
  const byPort = new Map();
  for (const r of raws) {
    const list = byPort.get(r.localPort) ?? byPort.set(r.localPort, []).get(r.localPort);
    const probe = { chassisMac: macOf(r.chassis), name: r.name, ip: r.ip };
    const hit = list.find((e) => sameIdentity(e, probe));
    if (hit) absorb(hit, r); else list.push(absorb(fresh(r), r));
  }
  const out = [];
  for (const [localPort, list] of byPort) {
    const l = list.filter((e) => e.protos.size === 1 && e.protos.has('lldp')); const c = list.filter((e) => e.protos.size === 1 && e.protos.has('cdp'));
    if (list.length === 2 && l.length === 1 && c.length === 1 && !ipConflict(l[0], c[0])) { // second passage : voisin unique annoncé sous deux identités
      const [a, b] = [l[0], c[0]]; b.protos.forEach((p) => a.protos.add(p));
      a.platform ??= b.platform; a.ip = b.ip ?? a.ip; a.port = b.port ?? a.port; a.name ??= b.name;
      b.caps.forEach((x) => a.caps.add(x)); a.nativeVlan ??= b.nativeVlan; a.watts ??= b.watts;
      list.splice(list.indexOf(b), 1);
    }
    for (const e of list) {
      const capabilities = CAPS.filter((x) => e.caps.has(x));
      const platform = e.platform ?? (e.descr ? e.descr.slice(0, 80) : null);
      out.push({
        localPort, remoteDeviceName: e.name, remotePort: e.port, remoteIp: e.ip, remoteChassisId: e.chassis,
        platform, systemDescription: e.descr, capabilities,
        deviceType: classifyDeviceType({ capabilities, platform: e.platform ?? '', systemDescription: e.descr ?? '', name: e.name ?? '' }),
        protocols: ['LLDP', 'CDP'].filter((p) => e.protos.has(p.toLowerCase())),
        vlanId: e.vlanId, nativeVlan: e.nativeVlan, powerDrawnWatts: e.watts,
      });
    }
  }
  return out.sort((a, b) => a.localPort.localeCompare(b.localPort, 'en', { numeric: true })).slice(0, MAX);
}

/** Ports portant un voisin d'infrastructure (switch / routeur) : jamais des ports d'accès pour la corrélation MAC ↔ IP. */
export const INFRA_TYPES = new Set(['switch', 'router']);
export const uplinkPorts = (neighbors = []) => new Set(neighbors.filter((n) => INFRA_TYPES.has(n.deviceType)).map((n) => shortName(n.localPort)));

/** Compteurs légers pour le snapshot et le widget. */
export const countNeighbors = (neighbors = []) => ({
  count: neighbors.length,
  lldp: neighbors.filter((n) => n.protocols.includes('LLDP')).length,
  cdp: neighbors.filter((n) => n.protocols.includes('CDP')).length,
});

/** Résumé borné publié sur le bus d'événements (aucun secret, aucune description libre). */
export const eventNeighbors = (neighbors = []) => neighbors.slice(0, 64).map((n) => ({
  localPort: n.localPort, remoteDeviceName: n.remoteDeviceName, remotePort: n.remotePort, remoteIp: n.remoteIp, deviceType: n.deviceType, protocols: n.protocols,
}));
