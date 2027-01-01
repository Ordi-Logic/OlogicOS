import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { ConnectorError } from './errors.js';

/** IPv4 pointé → entier non signé, ou null si le format n'est pas strictement `a.b.c.d` (octets 0-255, sans zéro initial). */
export function ipToInt(ip) {
  if (typeof ip !== 'string') return null;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    if (m[i].length > 1 && m[i][0] === '0') return null;
    const o = Number(m[i]);
    if (o > 255) return null;
    n = n * 256 + o;
  }
  return n;
}
export const intToIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

const inCidr = (n, base, bits) => (bits === 0 ? true : (n >>> (32 - bits)) === (ipToInt(base) >>> (32 - bits)));
/** Plages jamais scannables, quelle que soit la configuration (boucle locale, métadonnées cloud, multicast, broadcast…). */
const FORBIDDEN = [['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]];
const PRIVATE = [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]];

/** `forbidden` | `private` | `public` pour une adresse IPv4 (entier). */
export function classifyIp(n) {
  if (FORBIDDEN.some(([b, l]) => inCidr(n, b, l))) return 'forbidden';
  return PRIVATE.some(([b, l]) => inCidr(n, b, l)) ? 'private' : 'public';
}

const PING_MAX_BYTES = 8 * 1024;
const TCP_SEND_MAX_BYTES = 16 * 1024 * 1024;
const DNS_TYPES = ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'PTR', 'SRV'];
const TLS_CHAIN_MAX = 8;
const clean = (s, max) => String(s).replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '.').slice(0, max);

/**
 * Connecteur réseau brut (TCP / DNS inverse / ARP / ICMP) pour les modules de découverte.
 * Garde-fous dans le connecteur : IPv4 uniquement, plages interdites (loopback, link-local, multicast…),
 * plages publiques refusées sauf `allowPublic` (env ALLOW_PUBLIC_SCAN=true), bannière bornée,
 * concurrence globale plafonnée (toutes instances confondues).
 * Options de test uniquement (jamais exposées aux modules) : `allowLoopback`.
 */
export function createNetConnector({
  allowPublic = process.env.ALLOW_PUBLIC_SCAN === 'true',
  allowLoopback = false,
  maxConcurrency = 250,
  procArpPath = '/proc/net/arp',
  execFileImpl = execFile,
  createResolver = (opts) => new dns.Resolver(opts),
} = {}) {
  let active = 0;
  const waiters = [];
  const acquire = () => (active < maxConcurrency ? (active++, Promise.resolve()) : new Promise((r) => waiters.push(r)));
  const release = () => { const next = waiters.shift(); if (next) next(); else active--; };

  /** Valide une cible (IPv4 littérale) et retourne son entier. Lève INVALID_TARGET. */
  function assertTarget(ip) {
    const n = ipToInt(ip);
    if (n === null) throw new ConnectorError('INVALID_TARGET', 'adresse IPv4 attendue');
    const cls = classifyIp(n);
    if (cls === 'forbidden' && !(allowLoopback && inCidr(n, '127.0.0.0', 8))) throw new ConnectorError('INVALID_TARGET', 'plage interdite');
    if (cls === 'public' && !allowPublic) throw new ConnectorError('INVALID_TARGET', 'plage publique refusée');
    return n;
  }
  const assertPortNum = (p) => { if (!Number.isInteger(p) || p < 1 || p > 65535) throw new ConnectorError('INVALID_TARGET', 'port invalide'); return p; };

  /**
   * Sonde un port TCP. Ne lève pas pour un port fermé/filtré : c'est un résultat.
   * → { state:'open'|'closed'|'filtered', latencyMs, banner? }
   * `send` (Buffer|string) est écrit après connexion ; `readBanner` attend des octets (≤ maxBytes, défaut 1 Kio).
   */
  async function tcpProbe(ip, port, { timeoutMs = 800, readBanner = false, send, maxBytes = 1024, signal } = {}) {
    assertTarget(ip); assertPortNum(port);
    const t = Math.min(Math.max(Number(timeoutMs) || 800, 50), 10_000);
    const cap = Math.min(Math.max(Number(maxBytes) || 1024, 1), 2048);
    await acquire();
    try {
      return await new Promise((resolve) => {
        const t0 = Date.now();
        const sock = net.connect({ host: ip, port });
        let settled = false; let banner = Buffer.alloc(0); let opened = false; let latencyMs = 0;
        const done = (r) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); sock.destroy(); resolve(r); };
        const finishOpen = () => done({ state: 'open', latencyMs, ...(banner.length ? { banner: clean(banner.toString('latin1'), cap) } : {}) });
        const onAbort = () => done({ state: 'filtered', latencyMs: 0, aborted: true });
        const timer = setTimeout(() => (opened ? finishOpen() : done({ state: 'filtered', latencyMs: 0 })), t);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) return onAbort();
        sock.once('connect', () => {
          opened = true; latencyMs = Date.now() - t0;
          if (!readBanner && send === undefined) return finishOpen();
          if (send !== undefined) sock.write(send);
        });
        sock.on('data', (b) => { banner = Buffer.concat([banner, b]).subarray(0, cap); if (banner.length >= cap) finishOpen(); else setTimeout(finishOpen, 60); });
        sock.once('end', () => (opened ? finishOpen() : done({ state: 'closed', latencyMs: 0 })));
        sock.once('error', (e) => {
          if (opened) return finishOpen();
          // ECONNREFUSED = l'hôte répond (RST) : fermé mais vivant.
          done({ state: e.code === 'ECONNREFUSED' ? 'closed' : 'filtered', latencyMs: Date.now() - t0, ...(e.code === 'ECONNREFUSED' ? { alive: true } : {}) });
        });
      });
    } finally { release(); }
  }

  /**
   * Envoi TCP d'un flux binaire (≤ 16 Mio) sans lecture de réponse : impression JetDirect/RAW (port 9100), etc.
   * Mêmes garde-fous que tcpProbe (IPv4 littérale, plages interdites/publiques, concurrence globale).
   * → { ok: true, bytes, ms } ; lève INVALID_TARGET | TIMEOUT | CONNECT (codes génériques, jamais d'hôte ni de contenu).
   */
  async function tcpSend(ip, port, data, { timeoutMs = 30_000, signal } = {}) {
    assertTarget(ip); assertPortNum(port);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data ?? '');
    if (!buf.length || buf.length > TCP_SEND_MAX_BYTES) throw new ConnectorError('INVALID_TARGET', 'taille de données invalide');
    const t = Math.min(Math.max(Number(timeoutMs) || 30_000, 500), 120_000);
    await acquire();
    try {
      return await new Promise((resolve, reject) => {
        const t0 = Date.now();
        const sock = net.connect({ host: ip, port });
        let settled = false;
        const done = (err, r) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); sock.destroy(); err ? reject(err) : resolve(r); };
        const onAbort = () => done(new ConnectorError('TIMEOUT', 'envoi annulé'));
        const timer = setTimeout(() => done(new ConnectorError('TIMEOUT', 'envoi TCP : délai dépassé')), t);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) return onAbort();
        sock.once('connect', () => { sock.end(buf, () => { /* flush local ; la fermeture distante clôt l'envoi */ }); });
        sock.once('close', () => done(null, { ok: true, bytes: buf.length, ms: Date.now() - t0 }));
        sock.on('data', () => {}); // vide le tampon de lecture (statuts PJL éventuels) sans les exposer
        sock.once('error', () => done(new ConnectorError('CONNECT', 'envoi TCP impossible')));
      });
    } finally { release(); }
  }

  /** Lit le certificat présenté (sans le valider) : { subject, issuer, altNames, validTo }. Lève TLS/TIMEOUT. */
  async function tlsCert(ip, port, { timeoutMs = 1500, servername } = {}) {
    assertTarget(ip); assertPortNum(port);
    await acquire();
    try {
      return await new Promise((resolve, reject) => {
        const sock = tls.connect({ host: ip, port, rejectUnauthorized: false, ...(servername && !net.isIP(servername) ? { servername } : {}) });
        const timer = setTimeout(() => { sock.destroy(); reject(new ConnectorError('TIMEOUT', 'TLS : délai dépassé')); }, timeoutMs);
        sock.once('secureConnect', () => {
          clearTimeout(timer);
          const c = sock.getPeerCertificate();
          sock.destroy();
          if (!c || !Object.keys(c).length) return reject(new ConnectorError('TLS', 'aucun certificat'));
          resolve({
            subject: clean(c.subject?.CN ?? Object.values(c.subject ?? {}).join(' '), 256),
            issuer: clean(c.issuer?.CN ?? '', 256),
            altNames: clean(c.subjectaltname ?? '', 512),
            validTo: c.valid_to ?? null,
          });
        });
        sock.once('error', () => { clearTimeout(timer); sock.destroy(); reject(new ConnectorError('TLS', 'échec TLS')); });
      });
    } finally { release(); }
  }

  /**
   * Inspection TLS d'un service (certificat accepté même expiré ou auto-signé : on le lit, on ne lui fait pas confiance).
   * → { protocol, cipher, authorized, authorizationError, chain: [{ subject, issuer, altNames, validFrom, validTo, serialNumber, fingerprint256 }] }
   * Lève INVALID_TARGET | TIMEOUT | TLS.
   */
  async function tlsInspect(ip, port, { timeoutMs = 5000, servername } = {}) {
    assertTarget(ip); assertPortNum(port);
    const t = Math.min(Math.max(Number(timeoutMs) || 5000, 100), 10_000);
    const dn = (o) => Object.fromEntries(Object.entries(o ?? {}).slice(0, 16).map(([k, v]) => [clean(k, 64), clean(Array.isArray(v) ? v.join(', ') : v, 256)]));
    await acquire();
    try {
      return await new Promise((resolve, reject) => {
        const sock = tls.connect({
          host: ip, port, rejectUnauthorized: false,
          ...(servername && !net.isIP(servername) ? { servername } : {}),
        });
        const fail = (code, msg) => { clearTimeout(timer); sock.destroy(); reject(new ConnectorError(code, msg)); };
        const timer = setTimeout(() => fail('TIMEOUT', 'TLS : délai dépassé'), t);
        sock.once('secureConnect', () => {
          clearTimeout(timer);
          const chain = [];
          const seen = new Set();
          for (let c = sock.getPeerCertificate(true); c?.fingerprint256 && !seen.has(c.fingerprint256) && chain.length < TLS_CHAIN_MAX; c = c.issuerCertificate) {
            seen.add(c.fingerprint256);
            chain.push({
              subject: dn(c.subject), issuer: dn(c.issuer), altNames: clean(c.subjectaltname ?? '', 2048),
              validFrom: c.valid_from ?? null, validTo: c.valid_to ?? null,
              serialNumber: clean(c.serialNumber ?? '', 128), fingerprint256: c.fingerprint256,
            });
          }
          const out = {
            protocol: sock.getProtocol(), cipher: sock.getCipher()?.name ?? null,
            authorized: sock.authorized, authorizationError: sock.authorizationError ? clean(sock.authorizationError.code ?? sock.authorizationError, 128) : null,
            chain,
          };
          sock.destroy();
          if (!chain.length) return reject(new ConnectorError('TLS', 'aucun certificat'));
          resolve(out);
        });
        sock.once('error', () => fail('TLS', 'échec TLS'));
        sock.once('close', () => fail('TLS', 'connexion fermée'));
      });
    } finally { release(); }
  }

  /**
   * Requête DNS via le résolveur du serveur (aucune connexion vers la cible). Types en liste blanche.
   * → { records: [...], status: 'ok'|'nodata'|'nxdomain' } ; lève INVALID_TARGET | TIMEOUT | DNS.
   */
  async function dnsQuery(name, type, { timeoutMs = 5000 } = {}) {
    if (!DNS_TYPES.includes(type)) throw new ConnectorError('INVALID_TARGET', 'type DNS invalide');
    const isIp = type === 'PTR' && typeof name === 'string' && net.isIP(name) > 0;
    if (!isIp && (typeof name !== 'string' || !/^(?=.{1,253}\.?$)([A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)(\.[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)*\.?$/.test(name))) throw new ConnectorError('INVALID_TARGET', 'nom invalide');
    const t = Math.min(Math.max(Number(timeoutMs) || 5000, 100), 10_000);
    const resolver = createResolver({ timeout: t, tries: 1 });
    let timer;
    const deadline = new Promise((_, rej) => { timer = setTimeout(() => { resolver.cancel(); rej(new ConnectorError('TIMEOUT', 'DNS : délai dépassé')); }, t); });
    await acquire();
    try {
      const raw = await Promise.race([isIp ? resolver.reverse(name) : resolver.resolve(name, type), deadline]);
      // TXT : chaque enregistrement arrive en fragments de 255 octets.
      const records = (Array.isArray(raw) ? raw : [raw]).slice(0, 100).map((r) => {
        if (type === 'TXT') return clean([].concat(r).join(''), 4096);
        if (type === 'MX') return { priority: r.priority, exchange: clean(r.exchange, 253) };
        if (type === 'SRV') return { priority: r.priority, weight: r.weight, port: r.port, name: clean(r.name, 253) };
        return clean(r, 253);
      });
      return { records, status: records.length ? 'ok' : 'nodata' };
    } catch (e) {
      if (e instanceof ConnectorError) throw e;
      if (e?.code === 'ENODATA') return { records: [], status: 'nodata' };
      if (e?.code === 'ENOTFOUND') return { records: [], status: 'nxdomain' };
      if (e?.code === 'ETIMEOUT' || e?.code === 'ECANCELLED') throw new ConnectorError('TIMEOUT', 'DNS : délai dépassé');
      throw new ConnectorError('DNS', 'échec DNS');
    } finally { clearTimeout(timer); release(); }
  }

  /** Scanne une liste de ports avec un pool borné. → [{ port, state, latencyMs, banner? }] (ordre des ports). */
  async function scanPorts(ip, ports, { concurrency = 50, timeoutMs = 800, signal } = {}) {
    assertTarget(ip);
    const list = [...ports];
    list.forEach(assertPortNum);
    const out = new Array(list.length);
    let next = 0;
    const worker = async () => {
      while (next < list.length && !signal?.aborted) {
        const i = next++;
        out[i] = { port: list[i], ...(await tcpProbe(ip, list[i], { timeoutMs, signal })) };
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(concurrency, 1), maxConcurrency, list.length) }, worker));
    return out.filter(Boolean);
  }

  /** DNS inverse. → nom ou null (jamais d'exception pour « pas d'enregistrement »). */
  async function reverse(ip, { timeoutMs = 1500 } = {}) {
    assertTarget(ip);
    try {
      const names = await Promise.race([dns.reverse(ip), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), timeoutMs).unref())]);
      return names?.[0] ? clean(names[0], 253) : null;
    } catch { return null; }
  }

  /** Nom d'hôte → première IPv4 (puis revalidée par assertTarget : anti-rebinding, on scanne l'IP résolue). */
  async function resolve(host, { timeoutMs = 2000 } = {}) {
    if (typeof host !== 'string' || !/^(?!-)[A-Za-z0-9.-]{1,253}$/.test(host)) throw new ConnectorError('INVALID_TARGET', 'hôte invalide');
    if (ipToInt(host) !== null) { assertTarget(host); return host; }
    let addrs;
    try { addrs = await Promise.race([dns.resolve4(host), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), timeoutMs).unref())]); } catch { throw new ConnectorError('CONNECT', 'résolution impossible'); }
    const ip = addrs?.[0];
    if (!ip) throw new ConnectorError('CONNECT', 'résolution impossible');
    assertTarget(ip);
    return ip;
  }

  /** Une lecture de la table de voisinage : /proc/net/arp puis repli `ip neigh` (états FAILED/INCOMPLETE ignorés). */
  async function readNeighbour(ip) {
    try {
      const txt = await fs.readFile(procArpPath, 'utf8');
      for (const line of txt.split('\n').slice(1)) {
        const [addr, , flags, mac] = line.trim().split(/\s+/);
        if (addr === ip && flags !== '0x0' && mac && mac !== '00:00:00:00:00:00') return mac.toLowerCase();
      }
    } catch { /* /proc indisponible (non-Linux) : repli ip neigh */ }
    await acquire(); // chaque repli lance un processus
    return new Promise((resolve) => {
      execFileImpl('ip', ['neigh', 'show', ip], { timeout: 2000, maxBuffer: PING_MAX_BYTES }, (err, stdout) => {
        release();
        const line = err ? '' : String(stdout).split('\n').find((l) => /lladdr\s/i.test(l) && !/\b(FAILED|INCOMPLETE)\b/.test(l));
        const m = line && /lladdr\s+([0-9a-f:]{17})/i.exec(line);
        resolve(m ? m[1].toLowerCase() : null);
      });
    });
  }

  /** MAC depuis la table ARP locale (même segment L2 uniquement). Relit brièvement : le noyau finit parfois la résolution après la sonde. → 'aa:bb:cc:dd:ee:ff' | null. */
  async function arp(ip, { retries = 2, delayMs = 150 } = {}) {
    assertTarget(ip);
    for (let i = 0; ; i++) {
      const mac = await readNeighbour(ip);
      if (mac || i >= retries) return mac;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  /** Ping ICMP (binaire système, sans shell). → { alive, latencyMs? } ; `ping` absent ⇒ alive:false, unavailable:true. */
  async function ping(ip, { timeoutMs = 1000 } = {}) {
    assertTarget(ip);
    await acquire();
    return new Promise((resolve) => {
      execFileImpl('ping', ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), ip], { timeout: timeoutMs + 1000, maxBuffer: PING_MAX_BYTES }, (err, stdout) => {
        release();
        if (err) return resolve({ alive: false, ...(err.code === 'ENOENT' ? { unavailable: true } : {}) });
        const m = /time[=<]([\d.]+)/.exec(String(stdout));
        resolve({ alive: true, latencyMs: m ? Math.round(Number(m[1])) : null });
      });
    });
  }

  return { allowPublic, allowLoopback, tcpProbe, tcpSend, tlsCert, tlsInspect, dnsQuery, scanPorts, reverse, resolve, arp, ping, classify: (ip) => { const n = ipToInt(ip); return n === null ? null : classifyIp(n); }, assertTarget };
}
