import { ipToInt } from './ranges.js';
import { parsePortList } from './ports.js';

const HOST = /^(?!-)[A-Za-z0-9.-]{1,253}$/;
const bad = (code = 'invalid_input') => Object.assign(new Error(code), { code });

export const ip = (v) => { if (ipToInt(v) === null) throw bad(); return v; };
export const host = (v) => { if (typeof v !== 'string' || !HOST.test(v)) throw bad(); return v; };
export const ports = (v) => { const r = parsePortList(Array.isArray(v) ? v.join(',') : v); if (!r.ok) throw bad(r.error); return r.ports; };
/** Plafond pour les scans ciblés (ad hoc) : jamais de balayage de masse déguisé. */
export const MAX_ADHOC_PORTS = 500;
export const adhocPorts = (v) => { const p = ports(v); if (p.length > MAX_ADHOC_PORTS) throw bad('too_many_ports'); return p; };
export const label = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80);
export const notes = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').slice(0, 1000);
