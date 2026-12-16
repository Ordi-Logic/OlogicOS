import { PORTS } from './signatures.js';

export const MAX_CUSTOM_PORTS = 2000;
const QUICK = [21, 22, 23, 25, 53, 80, 111, 139, 143, 389, 443, 445, 515, 548, 554, 631, 873, 1433, 1723, 1883, 2049, 2375, 3000, 3128, 3306, 3389, 5000, 5001, 5432, 5900, 5985, 5986, 6379, 6443, 8000, 8006, 8007, 8080, 8086, 8096, 8123, 8443, 9000, 9090, 9100, 9200, 9443, 10000, 19999, 27017, 32400];
const TOP100 = [7, 9, 13, 21, 22, 23, 25, 26, 37, 53, 79, 80, 81, 88, 106, 110, 111, 113, 119, 135, 139, 143, 144, 179, 199, 389, 427, 443, 444, 445, 465, 513, 514, 515, 543, 544, 548, 554, 587, 631, 646, 873, 990, 993, 995, 1025, 1026, 1027, 1028, 1029, 1110, 1433, 1720, 1723, 1755, 1900, 2000, 2001, 2049, 2121, 2717, 3000, 3128, 3306, 3389, 3986, 4899, 5000, 5009, 5051, 5060, 5101, 5190, 5357, 5432, 5631, 5666, 5800, 5900, 6000, 6001, 6646, 7070, 8000, 8008, 8009, 8080, 8081, 8443, 8888, 9100, 9999, 10000, 32768, 49152, 49153, 49154, 49155, 49156, 49157];

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** « 22,80,8000-8100 » → { ok, ports, error } (1–65535, dédoublonné, trié, ≤ 2 000). */
export function parsePortList(text) {
  const set = new Set();
  for (const tok of String(text ?? '').split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(tok);
    if (!m) return { ok: false, ports: [], error: 'bad_port' };
    const a = Number(m[1]); const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b > 65535 || b < a) return { ok: false, ports: [], error: 'bad_port' };
    if (b - a + 1 > MAX_CUSTOM_PORTS) return { ok: false, ports: [], error: 'too_many_ports' };
    for (let p = a; p <= b; p++) { set.add(p); if (set.size > MAX_CUSTOM_PORTS) return { ok: false, ports: [], error: 'too_many_ports' }; }
  }
  if (!set.size) return { ok: false, ports: [], error: 'bad_port' };
  return { ok: true, ports: [...set].sort((x, y) => x - y), error: null };
}

/** Ports TCP d'un profil. `custom` lit `customPorts`. → { ok, ports, error } */
export function portsForProfile(profile, customPorts) {
  switch (profile ?? 'quick-homelab') {
    case 'quick-homelab': return { ok: true, ports: [...QUICK], error: null };
    case 'top-100': return { ok: true, ports: [...TOP100], error: null };
    case 'full-1-1024': return { ok: true, ports: range(1, 1024), error: null };
    case 'custom': return parsePortList(customPorts);
    default: return { ok: false, ports: [], error: 'bad_profile' };
  }
}

/** Ports informatifs (UDP) du dictionnaire : non scannés par le moteur natif. */
export const UDP_ONLY = Object.entries(PORTS).filter(([, v]) => v.udp).map(([k]) => Number(k));
