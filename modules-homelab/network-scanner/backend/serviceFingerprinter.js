// Détection de services OlogicOS : associe un port ouvert à un module installé (`targetModuleId`).
// Sondes légères, non intrusives (aucune authentification, aucune écriture) et bornées :
// 25 sondes simultanées au plus, 1 500 ms par sonde. Les sondes binaires passent par `ctx.connectors.net.tcpProbe`
// (le module n'importe jamais de driver). Texte non fiable toujours passé par `sanitize`.
import { sanitize, extractTitle } from './fingerprint.js';

export const MAX_PROBES = 25;
export const PROBE_TIMEOUT_MS = 1500;

const hex = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex');
// PostgreSQL SSLRequest : réponse 'S' ou 'N' sans authentification ni session.
const PG_SSL_REQUEST = hex('0000000804d2162f');
// TDS Pre-Login minimal (VERSION + ENCRYPTION), sans identifiants.
const TDS_PRELOGIN = hex('1201001a00000100' + '0000 0b0006' + '0100 110001' + 'ff' + '000000000000' + '00');
// MongoDB OP_QUERY `isMaster` sur admin.$cmd (handshake accepté par toutes les versions), construit octet par octet.
const MONGO_ISMASTER = (() => {
  const doc = Buffer.concat([Buffer.from([0x13, 0, 0, 0, 0x10]), Buffer.from('ismaster\0'), Buffer.from([1, 0, 0, 0, 0])]);
  const body = Buffer.concat([Buffer.alloc(4), Buffer.from('admin.$cmd\0'), Buffer.alloc(4), Buffer.from([0xff, 0xff, 0xff, 0xff]), doc]);
  const head = Buffer.alloc(16); head.writeInt32LE(16 + body.length, 0); head.writeInt32LE(1, 4); head.writeInt32LE(2004, 12);
  return Buffer.concat([head, body]);
})();

// IPP Get-Printer-Attributes (RFC 8011) minimal, demandant uniquement `printer-make-and-model` : lecture seule, sans authentification.
// Enveloppe HTTP/1.1 : une imprimante/serveur IPP répond `Content-Type: application/ipp` (même en erreur).
function ippProbe(ip, port) {
  const attr = (tag, name, value) => { const n = Buffer.from(name); const v = Buffer.from(value); const h = Buffer.alloc(3); h[0] = tag; h.writeUInt16BE(n.length, 1); const l = Buffer.alloc(2); l.writeUInt16BE(v.length); return Buffer.concat([h, n, l, v]); };
  const head = Buffer.from([0x01, 0x01, 0x00, 0x0b, 0, 0, 0, 1, 0x01]);
  const body = Buffer.concat([head, attr(0x47, 'attributes-charset', 'utf-8'), attr(0x48, 'attributes-natural-language', 'en'),
    attr(0x45, 'printer-uri', `ipp://${ip}:${port}/ipp/print`), attr(0x44, 'requested-attributes', 'printer-make-and-model'), Buffer.from([0x03])]);
  return Buffer.concat([Buffer.from(`POST /ipp/print HTTP/1.1\r\nHost: ${ip}:${port}\r\nContent-Type: application/ipp\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`, 'latin1'), body]);
}
/** Modèle lu dans la réponse binaire nettoyée (octets non imprimables → « . ») : valeur textuelle qui suit `printer-make-and-model`. */
export const ippModelOf = (banner) => { const m = /printer-make-and-model[^A-Za-z0-9]{0,6}([A-Za-z0-9][ -~]{2,59}?)(?:\.\.|$)/.exec(String(banner ?? '')); return m ? sanitize(m[1].replace(/\.+$/, ''), 60) : ''; };

const baseUrl = (scheme, ip, port) => `${scheme}://${ip}:${port}`;
const hostCfg = (ip, port, extra = {}) => ({ host: ip, port, ...extra });

/**
 * Catalogue extensible. `kind: 'http'` : GET `path` ; `kind: 'tcp'` : `send` puis lecture de la bannière.
 * `match` (RegExp, sur minuscules) : title | server | body | banner | header:<nom>. `version` : RegExp (groupe 1) ou `json: 'champ'`.
 * `prefill(ip, port, scheme)` → { name, config } : valeurs initiales du formulaire d'instance (jamais de secret).
 */
export const SERVICE_SIGNATURES = [
  { id: 'proxmox-ve', app: 'Proxmox VE', targetModuleId: 'proxmox-ve', category: 'virtualization', kind: 'http', ports: [8006], schemes: ['https'], path: '/', match: { title: /proxmox (virtual environment|ve)|\bpve\b/, server: /pve-api-daemon/ }, version: { body: /pve-manager\/([\d.]+)/i },
    prefill: (ip, port) => ({ name: `Proxmox VE (${ip})`, config: hostCfg(ip, port, { ignoreSslErrors: true }) }) },
  { id: 'pbs', app: 'Proxmox Backup Server', targetModuleId: 'backup-monitor', category: 'storage', kind: 'http', ports: [8007], schemes: ['https'], path: '/', match: { title: /proxmox backup server/ },
    prefill: (ip, port) => ({ name: `Proxmox Backup (${ip})`, config: { providerType: 'pbs', baseUrl: baseUrl('https', ip, port), ignoreSslErrors: true } }) },
  { id: 'opnsense', app: 'OPNsense', targetModuleId: 'opnsense', category: 'network-mgmt', kind: 'http', ports: [443, 8443, 80], path: '/', match: { title: /opnsense/, body: /opnsense/ },
    prefill: (ip, port, scheme) => ({ name: `OPNsense (${ip})`, config: hostCfg(ip, port, { ignoreSslErrors: scheme === 'https' }) }) },
  { id: 'pfsense', app: 'pfSense', targetModuleId: null, category: 'network-mgmt', kind: 'http', ports: [443, 8443, 80], path: '/', match: { title: /pfsense/ }, prefill: () => ({ name: '', config: {} }) },
  { id: 'cisco-wlc', app: 'Cisco Mobility Express', targetModuleId: 'cisco-mobility-express', category: 'network-mgmt', kind: 'http', ports: [443, 8443], path: '/', match: { title: /cisco (mobility|wireless|aironet|express)|wireless lan controller/ },
    prefill: (ip) => ({ name: `Cisco Mobility Express (${ip})`, config: { host: ip } }) },
  // WinRM : HTTP.sys répond sur /wsman (souvent 405 en GET). D'autres services HTTP.sys existent, mais pas sur ce port par défaut.
  { id: 'windows-winrm', app: 'Windows (WinRM HTTPS)', targetModuleId: 'windows', category: 'virtualization', kind: 'http', ports: [5986], schemes: ['https'], path: '/wsman', match: { server: /microsoft-httpapi/ },
    prefill: (ip, port) => ({ name: `Windows (${ip})`, config: { host: ip, transport: 'winrm', winrmPort: port, winrmUseSsl: true } }) },
  { id: 'windows-openssh', app: 'Windows (OpenSSH)', targetModuleId: 'windows', category: 'virtualization', kind: 'tcp', ports: [22], send: null, match: { banner: /^ssh-2\.0-openssh_for_windows/i }, version: { banner: /^ssh-2\.0-openssh_for_windows_([\w.\-+]+)/i },
    prefill: (ip, port) => ({ name: `Windows (${ip})`, config: { host: ip, transport: 'ssh', sshPort: port } }) },
  { id: 'ssh-netdev', app: 'Network device (SSH)', targetModuleId: 'network-devices', category: 'network-mgmt', kind: 'tcp', ports: [22], send: null, match: { banner: /^ssh-2\.0-(cisco|dropbear|mikrotik|rosssh|ubiquiti|routeros|hp|comware|huawei|juniper)/i }, version: { banner: /^ssh-2\.0-([\w.\-+]+)/i }, confidence: 'low',
    prefill: (ip, port) => ({ name: `Switch/Router (${ip})`, config: { host: ip, sshPort: port } }) },
  { id: 'docker-api', app: 'Docker Engine', targetModuleId: 'docker-manager', category: 'virtualization', kind: 'http', ports: [2375], schemes: ['http'], path: '/version', match: { body: /"apiversion"|"platform":\s*\{\s*"name":\s*"docker/ }, version: { json: 'Version' },
    prefill: (ip, port) => ({ name: `Docker (${ip})`, config: { connectionType: 'tcp-proxy', host: ip, port, tlsEnabled: false } }) },
  { id: 'docker-tls', app: 'Docker Engine (TLS)', targetModuleId: 'docker-manager', category: 'virtualization', kind: 'http', ports: [2376], schemes: ['https'], path: '/version', match: { status: [200, 400, 401, 403] }, confidence: 'low',
    prefill: (ip, port) => ({ name: `Docker (${ip})`, config: { connectionType: 'tcp-proxy', host: ip, port, tlsEnabled: true } }) },
  { id: 'portainer', app: 'Portainer', targetModuleId: 'docker-manager', category: 'virtualization', kind: 'http', ports: [9000, 9443], path: '/api/status', match: { body: /"instanceid"/ }, version: { json: 'Version' }, confidence: 'low',
    prefill: (ip) => ({ name: `Docker (${ip})`, config: { host: ip } }) },
  { id: 'postgres', app: 'PostgreSQL', targetModuleId: 'postgres-manager', category: 'database', kind: 'tcp', ports: [5432], send: PG_SSL_REQUEST, match: { banner: /^[SNE]/ }, minBytes: 1, maxBytes: 1,
    prefill: (ip, port) => ({ name: `PostgreSQL (${ip})`, config: hostCfg(ip, port) }) },
  { id: 'mysql', app: 'MySQL / MariaDB', targetModuleId: 'mysql-manager', category: 'database', kind: 'tcp', ports: [3306], send: null, match: { banner: /^.{3}[.\x00]\n\d+\.\d+[\w.\-+~]*/s }, version: { banner: /\n(\d+\.\d+[\w.\-+~]*)/ },
    prefill: (ip, port) => ({ name: `MySQL (${ip})`, config: hostCfg(ip, port) }) },
  { id: 'mssql', app: 'Microsoft SQL Server', targetModuleId: 'sqlserver-manager', category: 'database', kind: 'tcp', ports: [1433], send: TDS_PRELOGIN, match: { banner: /^\.\.\..\./s }, minBytes: 8, confidence: 'low',
    prefill: (ip, port) => ({ name: `SQL Server (${ip})`, config: hostCfg(ip, port) }) },
  { id: 'mongodb', app: 'MongoDB', targetModuleId: 'mongodb-manager', category: 'database', kind: 'tcp', ports: [27017], send: MONGO_ISMASTER, match: { banner: /ismaster|iswritableprimary|maxwireversion/i }, version: { banner: /version\W+(\d+\.\d+\.\d+)/i },
    prefill: (ip, port) => ({ name: `MongoDB (${ip})`, config: { connectionUri: `mongodb://${ip}:${port}` } }) },
  { id: 'home-assistant', app: 'Home Assistant', targetModuleId: 'home-assistant', category: 'iot', kind: 'http', ports: [8123], schemes: ['http', 'https'], path: '/', match: { title: /home assistant/, body: /home assistant/ },
    prefill: (ip, port, scheme) => ({ name: `Home Assistant (${ip})`, config: { baseUrl: baseUrl(scheme, ip, port) } }) },
  { id: 'jellyfin', app: 'Jellyfin', targetModuleId: 'jellyfin', category: 'media', kind: 'http', ports: [8096, 8920], path: '/System/Info/Public', match: { body: /"productname"\s*:\s*"jellyfin|"servername"/i }, version: { json: 'Version' }, nameFrom: 'ServerName',
    prefill: (ip, port, scheme, name) => ({ name: `${name || 'Jellyfin'} (${ip})`, config: { baseUrl: baseUrl(scheme, ip, port) } }) },
  { id: 'plex', app: 'Plex Media Server', targetModuleId: 'plex', category: 'media', kind: 'http', ports: [32400], schemes: ['http', 'https'], path: '/identity', match: { body: /mediacontainer|machineidentifier/i }, version: { body: /version="([\w.\-]+)"/ },
    prefill: (ip, port, scheme) => ({ name: `Plex (${ip})`, config: { baseUrl: baseUrl(scheme, ip, port) } }) },
  { id: 'truenas', app: 'TrueNAS', targetModuleId: 'truenas', category: 'storage', kind: 'http', ports: [80, 443], path: '/', match: { title: /truenas|freenas/ },
    prefill: (ip, port, scheme) => ({ name: `TrueNAS (${ip})`, config: { baseUrl: baseUrl(scheme, ip, port), ignoreSslErrors: scheme === 'https' } }) },
  { id: 'adguard', app: 'AdGuard Home', targetModuleId: 'adguard-home', category: 'network-mgmt', kind: 'http', ports: [3000, 80, 443], path: '/', match: { title: /adguard home/ },
    prefill: (ip, port, scheme) => ({ name: `AdGuard Home (${ip})`, config: { baseUrl: baseUrl(scheme, ip, port) } }) },
  { id: 'printer-ipp', app: 'Imprimante réseau (IPP)', targetModuleId: 'printers', category: 'iot', kind: 'tcp', ports: [631], send: ippProbe, match: { banner: /content-type:\s*application\/ipp/i }, minBytes: 12,
    prefill: (ip, port, _scheme, _nm, facts) => { const model = ippModelOf(facts?.banner); return { name: `${model || 'Imprimante'} (${ip})`, config: { host: ip, protocol: 'auto', ippPort: port, ippPath: '/ipp/print' } }; } },
  // JetDirect (RAW 9100) : le port seul est ambigu (node exporter, etc.) et on n'y envoie JAMAIS de données (une imprimante les imprimerait) → confiance basse, écartée si l'IPP a répondu.
  { id: 'printer-jetdirect', app: 'Imprimante réseau (JetDirect)', targetModuleId: 'printers', category: 'iot', kind: 'port', ports: [9100], confidence: 'low',
    prefill: (ip) => ({ name: `Imprimante (${ip})`, config: { host: ip, protocol: 'auto' } }) },
];

/** Sémaphore minimal : au plus `max` tâches simultanées. */
export function createSemaphore(max = MAX_PROBES) {
  let active = 0; const waiters = [];
  const release = () => { active--; const n = waiters.shift(); if (n) { active++; n(); } };
  return {
    get active() { return active; },
    async run(fn) {
      if (active >= max) await new Promise((r) => waiters.push(r));
      else active++;
      try { return await fn(); } finally { release(); }
    },
  };
}

const ok = (re, s) => !re || (s !== undefined && s !== null && re.test(String(s).toLowerCase()));
const testRe = (re, s) => !!re && s !== undefined && s !== null && re.test(String(s));

/** Applique `match` (OU entre clés, comme `matchRule`) à des faits collectés. Pur. */
export function matches(sig, facts) {
  const m = sig.match;
  if (m.status) return m.status.includes(facts.status);
  return Object.entries(m).some(([k, re]) => (k === 'banner' ? testRe(re, facts.banner) : ok(re, facts[k])));
}

function versionOf(sig, facts, json) {
  const v = sig.version;
  if (!v) return null;
  if (v.json && json && typeof json[v.json] === 'string') return sanitize(json[v.json], 40);
  for (const k of ['banner', 'body']) {
    if (!v[k] || !facts[k]) continue;
    const m = v[k].exec(String(facts[k]));
    if (m?.[1]) return sanitize(m[1], 40);
  }
  return null;
}

const tryJson = (t) => { try { const j = JSON.parse(t); return j && typeof j === 'object' ? j : null; } catch { return null; } };

async function probeHttp(sig, ip, port, ctx) {
  const schemes = sig.schemes ?? (port === 443 || port === 8443 || port === 9443 || port === 8920 ? ['https', 'http'] : ['http', 'https']);
  for (const scheme of schemes) {
    try {
      const res = await ctx.connectors.rest.request({ baseUrl: baseUrl(scheme, ip, port), path: sig.path, method: 'GET', timeoutMs: PROBE_TIMEOUT_MS, insecure: true, maxBytes: 128 * 1024, responseType: 'text' });
      const text = typeof res.body === 'string' ? res.body : '';
      const facts = { status: res.status, title: extractTitle(text), server: sanitize(res.headers?.server ?? '', 128), body: text.slice(0, 4096) };
      return { scheme, facts, json: tryJson(text) };
    } catch (e) {
      if (e.code === 'TOO_LARGE') return { scheme, facts: { status: 200, title: '', server: '', body: '' }, json: null };
      // TLS/PROTOCOL/CONNECT/TIMEOUT : schéma suivant
    }
  }
  return null;
}

async function probeTcp(sig, ip, port, ctx, banner) {
  if (!sig.send && banner) return { facts: { banner } };
  try {
    const r = await ctx.connectors.net.tcpProbe(ip, port, { timeoutMs: PROBE_TIMEOUT_MS, readBanner: true, ...(sig.send ? { send: typeof sig.send === 'function' ? sig.send(ip, port) : sig.send } : {}), maxBytes: 512 });
    if (r.state !== 'open' || !r.banner || r.banner.length < (sig.minBytes ?? 1)) return null;
    return { facts: { banner: r.banner } };
  } catch { return null; }
}

/**
 * Détecte les services OlogicOS d'un hôte vivant. Ne lève jamais.
 * `open` : ports ouverts déjà connus [{ port, banner? }] ; `scanned` : Set des ports déjà sondés par le scan (fermés = inutile de re-sonder).
 * `installed` : Set des ids de modules chargés (signatures sans module installé ignorées). `sem` : sémaphore partagé du scan.
 * → [{ ip, port, scheme, sigId, app, version, category, targetModuleId, confidence, suggestedName, prefill }]
 */
export async function detectServices(ip, open, ctx, { installed, scanned = new Set(), sem = createSemaphore(), signal, probeUnscanned = true } = {}) {
  const openMap = new Map((open ?? []).map((o) => [o.port, o]));
  const sigs = SERVICE_SIGNATURES.filter((s) => s.targetModuleId && installed?.has(s.targetModuleId));
  const portsToProbe = new Set();
  for (const s of sigs) for (const p of s.ports) if (openMap.has(p) || (probeUnscanned && !scanned.has(p))) portsToProbe.add(p);
  const confirmed = new Set(openMap.keys());
  const found = new Map(); // `${port}:${targetModuleId}` → service

  await Promise.all([...portsToProbe].map((port) => sem.run(async () => {
    if (signal?.aborted) return;
    if (!confirmed.has(port)) {
      try { const r = await ctx.connectors.net.tcpProbe(ip, port, { timeoutMs: PROBE_TIMEOUT_MS, readBanner: false, signal }); if (r.state !== 'open') return; } catch { return; }
      confirmed.add(port);
    }
    const bannerKnown = openMap.get(port)?.banner ?? null;
    const httpCache = new Map();
    for (const sig of sigs.filter((s) => s.ports.includes(port))) {
      if (signal?.aborted) return;
      let hit = null; let json = null; let scheme = 'tcp'; let facts = null;
      if (sig.kind === 'port') {
        facts = { banner: bannerKnown ?? '' };
        if (/^HTTP\//i.test(facts.banner)) continue; // un service HTTP sur ce port n'est pas une imprimante RAW
        hit = sig;
      } else if (sig.kind === 'http') {
        const key = `${sig.path}|${(sig.schemes ?? []).join()}`;
        if (!httpCache.has(key)) httpCache.set(key, await probeHttp(sig, ip, port, ctx));
        const r = httpCache.get(key); if (!r) continue;
        ({ scheme, facts, json } = r);
      } else {
        const r = await probeTcp(sig, ip, port, ctx, bannerKnown); if (!r) continue;
        facts = r.facts;
      }
      if (sig.kind !== 'port' && !matches(sig, facts)) continue;
      hit = sig;
      const version = versionOf(hit, facts, json);
      const nm = hit.nameFrom && json && typeof json[hit.nameFrom] === 'string' ? sanitize(json[hit.nameFrom], 60) : '';
      const pre = hit.prefill(ip, port, scheme, nm, facts);
      const key = `${port}:${hit.targetModuleId}`;
      const prev = found.get(key);
      if (prev && prev.confidence === 'high' && (hit.confidence ?? 'high') !== 'high') continue;
      found.set(key, {
        ip, port, scheme, sigId: hit.id, app: hit.app, version, category: hit.category, targetModuleId: hit.targetModuleId, confidence: hit.confidence ?? 'high',
        suggestedName: sanitize(pre.name, 100), prefill: { name: sanitize(pre.name, 100), config: pre.config },
      });
    }
  })));
  if ([...found.values()].some((x) => x.sigId === 'printer-ipp')) for (const [k, x] of found) if (x.sigId === 'printer-jetdirect') found.delete(k);
  return [...found.values()].sort((a, b) => a.port - b.port);
}
