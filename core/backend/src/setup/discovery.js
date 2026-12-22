import net from 'node:net';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';

/** Ports sondés → type d'équipement probable (moduleId du catalogue). Le cœur reste agnostique : simple table de suggestion. */
export const PROBE_PORTS = [22, 80, 443, 1433, 1521, 2375, 2376, 3306, 5432, 8006, 8096, 8123, 8080, 9090, 27017, 32400, 11434];
const WEB_PORTS = new Set([80, 443, 8006, 8096, 8123, 8080, 9090, 32400]);
const TLS_PORTS = new Set([443, 8006]);
const MAX_HOSTS = 1024; // /22
const MAX_BODY = 16_384;

export const ipToInt = (ip) => ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
export const intToIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

/** RFC 1918 + CGNAT (100.64/10). Loopback et lien-local refusés. */
export function isPrivateV4(ip) {
  const n = ipToInt(ip);
  const inR = (a, b) => n >= ipToInt(a) && n <= ipToInt(b);
  return inR('10.0.0.0', '10.255.255.255') || inR('172.16.0.0', '172.31.255.255') || inR('192.168.0.0', '192.168.255.255') || inR('100.64.0.0', '100.127.255.255');
}

/** `a.b.c.d/p` → { first, last, count } sur les hôtes utilisables ; erreur (code stable) si invalide, publique ou trop large. */
export function parseCidr(text) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(String(text ?? '').trim());
  if (!m || m[1].split('.').some((o) => Number(o) > 255)) throw Object.assign(new Error('invalid_cidr'), { code: 'invalid_cidr' });
  const prefix = Number(m[2]);
  if (prefix < 22 || prefix > 32) throw Object.assign(new Error('cidr_size'), { code: 'cidr_size' }); // /22 = 1024 adresses maximum
  if (!isPrivateV4(m[1])) throw Object.assign(new Error('cidr_not_private'), { code: 'cidr_not_private' });
  const size = 2 ** (32 - prefix);
  const base = (ipToInt(m[1]) & (~(size - 1) >>> 0)) >>> 0;
  const first = prefix >= 31 ? base : base + 1;
  const last = prefix >= 31 ? base + size - 1 : base + size - 2;
  return { first, last, count: last - first + 1, cidr: `${intToIp(base)}/${prefix}` };
}

const IGNORED_IF = /^(lo|docker\d*|br-|veth|virbr|vmnet|vboxnet|tun|tap|utun|awdl|llw)/i;
/** Interfaces IPv4 privées de l'hôte (Linux, macOS, Windows), sans loopback ni ponts de conteneurs. */
export function listInterfaces(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (IGNORED_IF.test(name)) continue;
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || !a.netmask || !isPrivateV4(a.address)) continue;
      const bits = a.netmask.split('.').reduce((n, o) => n + Number(o).toString(2).replace(/0/g, '').length, 0);
      const prefix = Math.max(bits, 22); // on ne propose jamais plus large qu'un /22
      const mask = (~(2 ** (32 - prefix) - 1)) >>> 0;
      out.push({ name, address: a.address, cidr: `${intToIp((ipToInt(a.address) & mask) >>> 0)}/${prefix}` });
    }
  }
  return out;
}

function probePort(ip, port, timeoutMs, signal) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port });
    const done = (ok) => { s.destroy(); signal?.removeEventListener('abort', onAbort); resolve(ok); };
    const onAbort = () => done(false);
    signal?.addEventListener('abort', onAbort, { once: true });
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

/** GET léger (titre + en-tête Server) ; certificats auto-signés acceptés (équipements d'infra), jamais d'identifiants envoyés. */
function fetchBanner(ip, port, timeoutMs) {
  return new Promise((resolve) => {
    const tls = TLS_PORTS.has(port);
    const req = (tls ? https : http).request({ host: ip, port, path: '/', method: 'GET', timeout: timeoutMs, rejectUnauthorized: false, headers: { 'user-agent': 'OlogicOS-setup', accept: 'text/html' } }, (res) => {
      let body = ''; res.setEncoding('utf8');
      res.on('data', (c) => { body += c; if (body.length > MAX_BODY) res.destroy(); });
      const end = () => resolve({ server: String(res.headers.server ?? '').slice(0, 80), title: (/<title[^>]*>([^<]{0,120})/i.exec(body)?.[1] ?? '').trim(), body: body.slice(0, MAX_BODY), status: res.statusCode });
      res.on('end', end); res.on('close', end); res.on('error', end);
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** Déduit le type d'équipement. `has(id)` filtre sur les modules réellement présents. */
export function classify(openPorts, banners, has = () => true) {
  const text = Object.values(banners).filter(Boolean).map((b) => `${b.title} ${b.server} ${b.body}`).join(' ').toLowerCase();
  const out = [];
  const add = (moduleId, reason, confidence = 'medium') => { if (has(moduleId) && !out.some((x) => x.moduleId === moduleId)) out.push({ moduleId, reason, confidence }); };
  const open = new Set(openPorts);
  if (open.has(8006) && /proxmox/.test(text)) add('proxmox-ve', 'proxmox', 'high');
  else if (open.has(8006)) add('proxmox-ve', 'port 8006');
  if (/opnsense/.test(text)) add('opnsense', 'opnsense', 'high');
  if (open.has(8123) || /home assistant/.test(text)) add('home-assistant', 'home assistant', open.has(8123) ? 'high' : 'medium');
  if (/truenas/.test(text)) add('truenas', 'truenas', 'high');
  if (/adguard/.test(text)) add('adguard-home', 'adguard', 'high');
  if (open.has(32400) || /plex/.test(text)) add('plex', 'plex');
  if (open.has(8096) && /jellyfin/.test(text)) add('jellyfin', 'jellyfin', 'high');
  if (/qbittorrent/.test(text)) add('qbittorrent', 'qbittorrent', 'high');
  if (open.has(3306)) add('mysql-manager', 'port 3306');
  if (open.has(5432)) add('postgres-manager', 'port 5432');
  if (open.has(1433)) add('sqlserver-manager', 'port 1433');
  if (open.has(1521)) add('oracle-manager', 'port 1521');
  if (open.has(27017)) add('mongodb-manager', 'port 27017');
  if (open.has(2375) || open.has(2376)) add('docker-manager', 'docker api');
  if (open.has(22) && !out.length) add('linux-host-monitor', 'ssh', 'low');
  if (open.has(11434)) out.push({ moduleId: 'ologicos-copilot', reason: 'ollama', confidence: 'medium', hidden: true });
  return out;
}

/**
 * Gestionnaire de scans (un seul à la fois, en mémoire, purgé après 10 min). Le scan est borné : plage privée ≤ /22,
 * concurrence limitée, timeout par sonde, annulable. Aucune donnée n'est écrite.
 */
export function createDiscovery({ has = () => true, timeoutMs = 600, concurrency = 128, now = () => Date.now() } = {}) {
  const scans = new Map();
  const purge = () => { for (const [id, s] of scans) if (now() - s.startedAt > 600_000) { s.abort.abort(); scans.delete(id); } };

  async function run(scan, { first, last }) {
    const ips = []; for (let n = first; n <= last; n++) ips.push(intToIp(n));
    let idx = 0;
    const worker = async () => {
      while (idx < ips.length && !scan.abort.signal.aborted) {
        const ip = ips[idx++];
        const results = await Promise.all(PROBE_PORTS.map(async (p) => ((await probePort(ip, p, timeoutMs, scan.abort.signal)) ? p : 0)));
        const open = results.filter(Boolean);
        scan.scanned++;
        if (!open.length) continue;
        const banners = {};
        for (const p of open.filter((x) => WEB_PORTS.has(x)).slice(0, 3)) banners[p] = await fetchBanner(ip, p, 1500);
        const title = Object.values(banners).find((b) => b?.title)?.title ?? '';
        scan.hosts.push({ ip, openPorts: open, title, suggestions: classify(open, banners, has).filter((s) => !s.hidden), ollama: open.includes(11434) });
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, ips.length) }, worker));
    scan.status = scan.abort.signal.aborted ? 'cancelled' : 'done';
  }

  return {
    start(cidr) {
      purge();
      if ([...scans.values()].some((s) => s.status === 'running')) throw Object.assign(new Error('scan_running'), { code: 'scan_running' });
      const range = parseCidr(cidr);
      if (range.count > MAX_HOSTS) throw Object.assign(new Error('cidr_size'), { code: 'cidr_size' });
      const scan = { id: randomUUID(), cidr: range.cidr, total: range.count, scanned: 0, hosts: [], status: 'running', startedAt: now(), abort: new AbortController() };
      scans.set(scan.id, scan);
      run(scan, range).catch(() => { scan.status = 'error'; });
      return scan.id;
    },
    get(id) {
      const s = scans.get(id);
      if (!s) return null;
      return { id: s.id, cidr: s.cidr, status: s.status, total: s.total, scanned: s.scanned, hosts: [...s.hosts].sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip)) };
    },
    cancel(id) { scans.get(id)?.abort.abort(); },
    stopAll() { for (const s of scans.values()) s.abort.abort(); },
  };
}

/** Détection d'Ollama : candidats fixes (jamais d'URL libre), réponse `/api/tags` → modèles installés. */
export async function detectOllama({ candidates, fetchImpl = fetch, timeoutMs = 1500 } = {}) {
  const found = [];
  for (const url of candidates) {
    try {
      const res = await fetchImpl(`${url}/api/tags`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
      if (!res.ok) continue;
      const j = await res.json();
      const models = (Array.isArray(j?.models) ? j.models : []).map((m) => String(m.name ?? m.model ?? '')).filter(Boolean).slice(0, 50);
      found.push({ url, models });
    } catch { /* injoignable */ }
  }
  return found;
}
