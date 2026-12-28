import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import dgram from 'node:dgram';
import { X509Certificate } from 'node:crypto';

/**
 * Service d'écoute du cœur (`ctx.listeners`, permission `net:listen`). Un module ne crée jamais de socket : il enregistre des « sites »
 * (hôtes + ports) et fournit un handler. Un seul serveur Node par (port, protocole) est partagé par tous les sites de ce port ;
 * le routage se fait par en-tête `Host` (HTTP) ou SNI (HTTPS), nom exact puis joker `*.exemple.com`, puis site « par défaut ».
 * Aucun secret dans les erreurs : codes génériques (`PORT_IN_USE`, `CERT_INVALID`, `HOST_CONFLICT`…).
 */

export class ListenerError extends Error {
  constructor(code) { super(code); this.name = 'ListenerError'; this.code = code; }
}

const HOST_RE = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const DEFAULT_LIMITS = {
  maxHeaderSize: 16 * 1024, headersTimeoutMs: 15_000, requestTimeoutMs: 300_000, keepAliveTimeoutMs: 5_000,
  maxConnections: 2000, maxConnectionsPerIp: 100,
  // UDP : débit par IP source (datagrammes/s), taille max d'une requête sur le port d'écoute, sessions éphémères (TFTP…).
  udpRatePerIp: 200, udpMaxRequest: 2048, maxUdpSessions: 256, udpSessionIdleMs: 30_000,
};
/** Plafonds des options UDP qu'un module peut relever pour SON port (syslog : messages longs, pare-feu bavard). */
const UDP_CAPS = { maxRequest: 65_535, ratePerIp: 20_000, recvBufferBytes: 16 * 1024 * 1024 };
const ACME_PREFIX = '/.well-known/acme-challenge/';
const ACME_PORT = 80;
const DEFAULT_POLICY = { minPort: 1, maxPort: 65535, denyPorts: [27017, 27018, 5432, 3306] };

/** Normalise et valide un nom d'hôte (FQDN, joker `*.x`, littéral IP). Retourne `null` si invalide. */
export function normalizeHost(h) {
  if (typeof h !== 'string') return null;
  const v = h.trim().toLowerCase().replace(/\.$/, '');
  if (!v || v.length > 253) return null;
  if (net.isIP(v)) return v;
  return HOST_RE.test(v) ? v : null;
}

/** Hôte d'une requête : en-tête `Host` sans port, en minuscules (IPv6 entre crochets conservée sans eux). */
export function hostOf(value) {
  if (typeof value !== 'string' || !value || value.length > 300) return '';
  let v = value.trim().toLowerCase();
  if (v.startsWith('[')) { const i = v.indexOf(']'); return i > 0 ? v.slice(1, i) : ''; }
  const i = v.lastIndexOf(':');
  if (i >= 0 && v.indexOf(':') === i) v = v.slice(0, i);
  return v.replace(/\.$/, '');
}

function matchSite(sites, host) {
  let wild = null; let def = null;
  for (const s of sites.values()) {
    if (host) {
      if (s.hostSet.has(host)) return s;
      if (!wild) for (const w of s.wildcards) if (host.length > w.length && host.endsWith(w)) { wild = s; break; }
    }
    if (s.isDefault) def = s;
  }
  return wild ?? def;
}

/** Vrai si `ip` appartient à un des proxys de confiance (liste d'IP ou de CIDR). */
function proxyList(list) {
  const bl = new net.BlockList();
  for (const e of list ?? []) {
    if (typeof e !== 'string') continue;
    const [addr, bits] = e.trim().split('/');
    const fam = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
    if (!fam) continue;
    try { if (bits === undefined) bl.addAddress(addr, fam); else bl.addSubnet(addr, Number(bits), fam); } catch { /* entrée ignorée */ }
  }
  return (ip) => { try { return bl.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4'); } catch { return false; } };
}

const stripV6 = (ip) => (typeof ip === 'string' && ip.startsWith('::ffff:') ? ip.slice(7) : ip ?? '');

export function createListenerManager({ log = console, policy = () => DEFAULT_POLICY, limits = DEFAULT_LIMITS, httpModule = http, httpsModule = https, acmePort = ACME_PORT } = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const desired = new Map(); // owner -> spec normalisée
  const tcpDesired = new Map(); // owner -> { port, address, handler } (socket TCP brut, un propriétaire par port)
  const udpDesired = new Map(); // owner -> { port, address, handler } (socket UDP, un propriétaire par port)
  const udpSessions = new Set(); // sessions UDP éphémères ouvertes (plafonnées globalement)
  const servers = new Map(); // `${proto}:${port}` -> { server, proto, port, address, sites: Map(owner -> site), perIp: Map, state }
  const failures = new Map(); // `${owner}:${proto}` -> code
  const challenges = new Map(); // jeton ACME HTTP-01 -> réponse attendue

  const pol = () => ({ ...DEFAULT_POLICY, ...(typeof policy === 'function' ? policy() : policy) });

  function secureContextOf(cert) {
    try {
      const ctx = tls.createSecureContext({ cert: cert.certificatePem, key: cert.privateKeyPem, passphrase: cert.passphrase || undefined, minVersion: 'TLSv1.2' });
      const x = new X509Certificate(cert.certificatePem);
      return { ctx, notAfter: new Date(x.validTo).toISOString() };
    } catch { throw new ListenerError('CERT_INVALID'); }
  }

  function normalize(spec) {
    if (!spec || typeof spec !== 'object') throw new ListenerError('INVALID_INPUT');
    const hosts = [];
    for (const h of spec.hosts ?? []) { const n = normalizeHost(h); if (!n) throw new ListenerError('INVALID_HOST'); if (!hosts.includes(n)) hosts.push(n); }
    const p = pol();
    const portOf = (v) => {
      if (v === undefined || v === null) return null;
      if (!Number.isInteger(v) || v < 1 || v > 65535) throw new ListenerError('INVALID_PORT');
      if (v < p.minPort || v > p.maxPort || p.denyPorts.includes(v)) throw new ListenerError('PORT_DENIED');
      return v;
    };
    const httpPort = portOf(spec.http?.port);
    const httpsPort = portOf(spec.https?.port);
    if (httpPort === null && httpsPort === null) throw new ListenerError('NO_PORT');
    if (httpPort !== null && httpPort === httpsPort) throw new ListenerError('PORT_PROTOCOL_MISMATCH');
    if (typeof spec.handler !== 'function') throw new ListenerError('INVALID_INPUT');
    const address = spec.bindAddress ? String(spec.bindAddress) : '0.0.0.0';
    if (!net.isIP(address)) throw new ListenerError('INVALID_ADDRESS');
    const isDefault = spec.isDefault === true || hosts.length === 0;
    let secure = null;
    if (httpsPort !== null) {
      if (!spec.https?.certificate) throw new ListenerError('CERT_INVALID');
      secure = secureContextOf(spec.https.certificate);
    }
    return {
      hosts, address, isDefault, handler: spec.handler, httpPort, httpsPort, secure,
      hostSet: new Set(hosts.filter((h) => !h.startsWith('*.'))),
      wildcards: hosts.filter((h) => h.startsWith('*.')).map((h) => h.slice(1)),
      isTrusted: proxyList(spec.trustedProxies),
    };
  }

  function normalizeTcp(spec) {
    if (!spec || typeof spec !== 'object' || typeof spec.handler !== 'function') throw new ListenerError('INVALID_INPUT');
    const p = pol();
    const port = spec.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ListenerError('INVALID_PORT');
    if (port < p.minPort || port > p.maxPort || p.denyPorts.includes(port)) throw new ListenerError('PORT_DENIED');
    const address = spec.bindAddress ? String(spec.bindAddress) : '0.0.0.0';
    if (!net.isIP(address)) throw new ListenerError('INVALID_ADDRESS');
    const secure = spec.tls ? secureContextOf(spec.tls.certificate ?? {}) : null;
    const tlsOptions = secure ? { cert: spec.tls.certificate.certificatePem, key: spec.tls.certificate.privateKeyPem, passphrase: spec.tls.certificate.passphrase || undefined, minVersion: 'TLSv1.2' } : null;
    return { port, address, handler: spec.handler, isTrusted: proxyList(spec.trustedProxies), secure, tlsOptions };
  }

  /** Mêmes bornes de port/adresse que le TCP (espaces de ports distincts), plus des limites propres au port, plafonnées. */
  function normalizeUdp(spec) {
    const base = normalizeTcp(spec);
    const bounded = (key) => {
      const v = spec[key];
      if (v === undefined) return undefined;
      if (!Number.isInteger(v) || v < 1) throw new ListenerError('INVALID_INPUT');
      return Math.min(v, UDP_CAPS[key]);
    };
    return { ...base, maxRequest: bounded('maxRequest'), ratePerIp: bounded('ratePerIp'), recvBufferBytes: bounded('recvBufferBytes') };
  }

  /** Un port UDP ne se partage pas : un seul propriétaire. */
  function udpConflictOf(owner, t) {
    for (const [o, d] of udpDesired) if (o !== owner && d.port === t.port) return 'PORT_TAKEN';
    return null;
  }

  /** Un port TCP brut ne se partage pas : un seul propriétaire, et jamais le port d'un site HTTP(S). */
  function tcpConflictOf(owner, t) {
    for (const [o, d] of tcpDesired) if (o !== owner && d.port === t.port) return 'PORT_TAKEN';
    for (const d of desired.values()) if (d.httpPort === t.port || d.httpsPort === t.port) return 'PORT_PROTOCOL_MISMATCH';
    return null;
  }

  /** Conflits avec les AUTRES propriétaires déjà enregistrés. Retourne un code ou `null`. */
  function conflictOf(owner, n) {
    for (const [o, t] of tcpDesired) {
      if (o !== owner && (t.port === n.httpPort || t.port === n.httpsPort)) return 'PORT_PROTOCOL_MISMATCH';
    }
    for (const [o, d] of desired) {
      if (o === owner) continue;
      for (const [proto, port] of [['http', n.httpPort], ['https', n.httpsPort]]) {
        if (port === null) continue;
        const otherProto = d.httpPort === port ? 'http' : d.httpsPort === port ? 'https' : null;
        if (!otherProto) continue;
        if (otherProto !== proto) return 'PORT_PROTOCOL_MISMATCH';
        if (d.address !== n.address) return 'ADDRESS_MISMATCH';
        if (n.isDefault && d.isDefault) return 'DEFAULT_CONFLICT';
        for (const h of n.hosts) if (d.hosts.includes(h)) return 'HOST_CONFLICT';
      }
    }
    return null;
  }

  function track(entry) {
    const { server } = entry;
    server.on('connection', (sock) => {
      const ip = stripV6(sock.remoteAddress);
      const n = (entry.perIp.get(ip) ?? 0) + 1;
      if (n > lim.maxConnectionsPerIp) { sock.destroy(); return; }
      entry.perIp.set(ip, n);
      sock.once('close', () => { const c = (entry.perIp.get(ip) ?? 1) - 1; if (c <= 0) entry.perIp.delete(ip); else entry.perIp.set(ip, c); });
    });
    server.on('clientError', (_e, sock) => { if (sock.writable) sock.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); else sock.destroy(); });
    server.on('tlsClientError', () => {});
  }

  function dispatch(entry, secure) {
    return (req, res) => {
      // Défi ACME : avant le routage par `Host`, pour ne dépendre d'aucun site (jeton inconnu : routage normal).
      if (!secure && entry.port === acmePort && req.method === 'GET' && req.url?.startsWith(ACME_PREFIX)) {
        const answer = challenges.get(req.url.slice(ACME_PREFIX.length));
        if (answer) { res.writeHead(200, { 'content-type': 'application/octet-stream', connection: 'close' }); res.end(answer); return; }
      }
      const host = hostOf(req.headers.host);
      const site = matchSite(entry.sites, host);
      if (!site) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }); res.end('Not found'); return; }
      const direct = stripV6(req.socket.remoteAddress);
      let clientIp = direct;
      if (site.isTrusted(direct)) {
        const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        // On remonte la chaîne depuis la droite jusqu'au premier saut qui n'est pas un proxy de confiance.
        for (let i = xff.length - 1; i >= 0; i--) { clientIp = stripV6(xff[i]); if (!site.isTrusted(clientIp)) break; }
      }
      res.removeHeader('x-powered-by');
      Promise.resolve().then(() => site.handler(req, res, { secure, clientIp, host, siteId: site.owner })).catch((e) => {
        log.warn?.({ owner: site.owner, code: e?.code }, 'Listener : erreur du handler');
        if (!res.headersSent) { res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }); res.end('Internal error'); } else res.destroy();
      });
    };
  }

  /** Anti-abus UDP : plafond de datagrammes par seconde et par IP source. */
  function udpAllow(entry, ip, limit) {
    const now = Date.now();
    let r = entry.rate.get(ip);
    if (!r || now - r.t >= 1000) { r = { t: now, n: 0 }; entry.rate.set(ip, r); }
    r.n++;
    if (entry.rate.size > 10_000) for (const [k, v] of entry.rate) if (now - v.t >= 1000) entry.rate.delete(k);
    return r.n <= limit;
  }

  const sendOn = (sock, buf, port, addr) => new Promise((resolve) => {
    try { sock.send(buf, port, addr, (e) => resolve(!e)); } catch { resolve(false); }
  });

  /**
   * Session UDP éphémère liée à UN pair (adresse + port) : socket sur port aléatoire (le TID du TFTP), fermé après inactivité.
   * Le module ne reçoit jamais le socket : `send`, `onMessage`, `onClose`, `close`. Les datagrammes d'un autre pair sont ignorés.
   */
  function openUdpSession(entry, rinfo) {
    if (udpSessions.size >= lim.maxUdpSessions) return Promise.resolve(null);
    const sock = dgram.createSocket(net.isIPv6(entry.address) ? 'udp6' : 'udp4');
    const sess = { sock, entry, closed: false };
    const msgCbs = []; const closeCbs = [];
    const idle = () => { clearTimeout(sess.timer); sess.timer = setTimeout(() => api.close(), lim.udpSessionIdleMs); sess.timer.unref?.(); };
    const api = {
      remote: { address: stripV6(rinfo.address), port: rinfo.port },
      port: 0,
      send: (buf) => { if (sess.closed) return Promise.resolve(false); idle(); return sendOn(sock, buf, rinfo.port, rinfo.address); },
      onMessage: (fn) => { msgCbs.push(fn); },
      onClose: (fn) => { closeCbs.push(fn); },
      close: () => {
        if (sess.closed) return; sess.closed = true; clearTimeout(sess.timer);
        udpSessions.delete(sess); entry.sessions.delete(sess);
        try { sock.close(); } catch { /* déjà fermé */ }
        for (const f of closeCbs) { try { f(); } catch { /* callback module */ } }
      },
    };
    sock.on('error', () => api.close());
    sock.on('message', (msg, ri) => {
      if (ri.port !== rinfo.port || stripV6(ri.address) !== stripV6(rinfo.address)) return; // TID invalide : ignoré
      idle();
      for (const f of msgCbs) { try { f(msg); } catch { /* callback module */ } }
    });
    udpSessions.add(sess); entry.sessions.add(sess);
    return new Promise((resolve) => {
      sock.once('listening', () => { api.port = sock.address().port; idle(); resolve(api); });
      sock.once('error', () => resolve(null));
      sock.bind(0, entry.address);
    });
  }

  function createEntry(proto, port, address, tlsOptions = null) {
    const entry = { proto, port, address, secured: !!tlsOptions, sites: new Map(), perIp: new Map(), server: null, listening: false };
    if (proto === 'udp') {
      entry.rate = new Map(); entry.sessions = new Set();
      entry.server = dgram.createSocket(net.isIPv6(address) ? 'udp6' : 'udp4');
      entry.server.on('message', (msg, rinfo) => {
        const site = entry.sites.values().next().value;
        if (!site || msg.length > (site.maxRequest ?? lim.udpMaxRequest)) return;
        const clientIp = stripV6(rinfo.address);
        if (!udpAllow(entry, clientIp, site.ratePerIp ?? lim.udpRatePerIp)) return;
        const udp = {
          clientIp, siteId: site.owner,
          send: (buf) => sendOn(entry.server, buf, rinfo.port, rinfo.address),
          openSession: () => openUdpSession(entry, rinfo),
        };
        Promise.resolve().then(() => site.handler(msg, rinfo, udp)).catch((e) => {
          log.warn?.({ owner: site.owner, code: e?.code }, 'Listener : erreur du handler UDP');
        });
      });
      return entry;
    }
    if (proto === 'tcp') {
      const onSocket = (sock) => {
        const site = entry.sites.values().next().value;
        if (!site) { sock.destroy(); return; }
        sock.on('error', () => {}); // une erreur de socket ne doit jamais remonter au processus
        const clientIp = stripV6(sock.remoteAddress);
        Promise.resolve().then(() => site.handler(sock, { clientIp, siteId: site.owner })).catch((e) => {
          log.warn?.({ owner: site.owner, code: e?.code }, 'Listener : erreur du handler TCP');
          sock.destroy();
        });
      };
      // TLS : le handler reçoit le socket déjà chiffré (`secureConnection`) ; les limites de connexions restent sur `connection`.
      entry.server = tlsOptions
        ? tls.createServer({ ...tlsOptions, allowHalfOpen: false, handshakeTimeout: 10_000 }, onSocket)
        : net.createServer({ allowHalfOpen: false }, onSocket);
      entry.server.maxConnections = lim.maxConnections;
      track(entry);
      return entry;
    }
    const opts = { maxHeaderSize: lim.maxHeaderSize, requestTimeout: lim.requestTimeoutMs, keepAliveTimeout: lim.keepAliveTimeoutMs };
    const handler = dispatch(entry, proto === 'https');
    if (proto === 'https') {
      entry.server = httpsModule.createServer({
        ...opts, minVersion: 'TLSv1.2',
        SNICallback: (name, cb) => {
          const site = matchSite(entry.sites, hostOf(name));
          if (site?.secure) cb(null, site.secure.ctx); else cb(new Error('NO_SITE'));
        },
      }, handler);
    } else entry.server = httpModule.createServer(opts, handler);
    entry.server.headersTimeout = lim.headersTimeoutMs;
    entry.server.maxConnections = lim.maxConnections;
    track(entry);
    return entry;
  }

  function listen(entry) {
    if (entry.proto === 'udp') {
      return new Promise((resolve) => {
        const onError = (e) => { entry.server.off('listening', onOk); resolve(e.code === 'EADDRINUSE' ? 'PORT_IN_USE' : e.code === 'EACCES' ? 'PORT_DENIED' : 'BIND_FAILED'); };
        const onOk = () => {
          entry.server.off('error', onError); entry.listening = true;
          entry.server.on('error', (e) => log.warn?.({ port: entry.port, code: e?.code }, 'Listener : erreur UDP'));
          const size = entry.sites.values().next().value?.recvBufferBytes;
          if (size) { try { entry.server.setRecvBufferSize(size); } catch { /* le système borne la taille : on garde la valeur par défaut */ } }
          resolve(null);
        };
        entry.server.once('error', onError); entry.server.once('listening', onOk);
        try { entry.server.bind(entry.port, entry.address); } catch { entry.server.off('listening', onOk); entry.server.off('error', onError); resolve('BIND_FAILED'); }
      });
    }
    return new Promise((resolve) => {
      const onError = (e) => { entry.server.off('listening', onOk); resolve(e.code === 'EADDRINUSE' ? 'PORT_IN_USE' : e.code === 'EACCES' ? 'PORT_DENIED' : 'BIND_FAILED'); };
      const onOk = () => { entry.server.off('error', onError); entry.listening = true; entry.server.on('error', (e) => log.warn?.({ port: entry.port, code: e?.code }, 'Listener : erreur serveur')); resolve(null); };
      entry.server.once('error', onError); entry.server.once('listening', onOk);
      entry.server.listen(entry.port, entry.address);
    });
  }

  const close = (entry) => new Promise((resolve) => {
    if (!entry.listening) { resolve(); return; }
    entry.listening = false;
    for (const sess of [...(entry.sessions ?? [])]) { try { sess.sock.close(); } catch { /* déjà fermé */ } udpSessions.delete(sess); }
    entry.sessions?.clear();
    entry.server.close(() => resolve());
    entry.server.closeIdleConnections?.();
    const t = setTimeout(() => entry.server.closeAllConnections?.(), 2000); t.unref?.();
  });

  /** Aligne les serveurs sur les sites désirés : démarre ce qui manque, met à jour les routes, ferme les ports devenus vides. */
  async function reconcile() {
    const want = new Map(); // key -> { proto, port, address, sites: Map }
    for (const [owner, d] of desired) {
      for (const [proto, port] of [['http', d.httpPort], ['https', d.httpsPort]]) {
        if (port === null) continue;
        const key = `${proto}:${port}`;
        if (!want.has(key)) want.set(key, { proto, port, address: d.address, sites: new Map() });
        want.get(key).sites.set(owner, { ...d, owner });
      }
    }
    for (const [owner, t] of tcpDesired) {
      const key = `tcp:${t.port}`;
      if (!want.has(key)) want.set(key, { proto: 'tcp', port: t.port, address: t.address, sites: new Map() });
      want.get(key).sites.set(owner, { ...t, owner });
    }
    for (const [owner, t] of udpDesired) {
      const key = `udp:${t.port}`;
      if (!want.has(key)) want.set(key, { proto: 'udp', port: t.port, address: t.address, sites: new Map() });
      want.get(key).sites.set(owner, { ...t, owner });
    }
    // Défi en cours sans aucun site sur le port 80 : serveur ouvert le temps du défi.
    if (challenges.size && !want.has(`http:${acmePort}`)) want.set(`http:${acmePort}`, { proto: 'http', port: acmePort, address: '0.0.0.0', sites: new Map() });
    for (const [key, entry] of [...servers]) {
      if (!want.has(key)) { servers.delete(key); await close(entry); }
    }
    failures.clear();
    for (const [key, w] of want) {
      let entry = servers.get(key);
      const site = w.sites.values().next().value;
      const tlsOptions = w.proto === 'tcp' ? site?.tlsOptions ?? null : null;
      if (entry && (entry.address !== w.address || (w.proto === 'tcp' && entry.secured !== !!tlsOptions))) { servers.delete(key); await close(entry); entry = null; }
      if (!entry) { entry = createEntry(w.proto, w.port, w.address, tlsOptions); servers.set(key, entry); }
      else if (tlsOptions) entry.server.setSecureContext(tlsOptions); // certificat renouvelé sans fermer le port
      entry.sites = w.sites; // remplacement atomique de la table de routage (certificats inclus)
      if (!entry.listening) {
        const code = await listen(entry);
        if (code) {
          servers.delete(key);
          for (const o of w.sites.keys()) failures.set(`${o}:${w.proto}`, code);
          if (w.proto === 'http' && w.port === acmePort) failures.set('acme', code);
        }
      }
    }
  }

  function statusOf(owner) {
    const t = tcpDesired.get(owner);
    if (t) return { address: t.address, tcp: { port: t.port, listening: servers.get(`tcp:${t.port}`)?.listening === true, code: failures.get(`${owner}:tcp`) ?? null }, ...(t.secure ? { certNotAfter: t.secure.notAfter } : {}) };
    const u = udpDesired.get(owner);
    if (u) return { address: u.address, udp: { port: u.port, listening: servers.get(`udp:${u.port}`)?.listening === true, code: failures.get(`${owner}:udp`) ?? null } };
    const d = desired.get(owner);
    if (!d) return null;
    const one = (proto, port) => (port === null ? null : { port, listening: servers.get(`${proto}:${port}`)?.listening === true, code: failures.get(`${owner}:${proto}`) ?? null });
    return { hosts: d.hosts, address: d.address, isDefault: d.isDefault, http: one('http', d.httpPort), https: one('https', d.httpsPort), certNotAfter: d.secure?.notAfter ?? null };
  }

  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  const self = {
    /** Valide sans enregistrer : lève `ListenerError` (code) ou retourne `{ ok: true }`. */
    validate(owner, spec) { const n = normalize(spec); const c = conflictOf(owner, n); if (c) throw new ListenerError(c); return { ok: true }; },
    /** Enregistre (ou remplace) un site. Lève `ListenerError` pour une entrée invalide ou en conflit ; un port occupé n'est PAS une exception : voir `status`. */
    bind: (owner, spec) => serial(async () => {
      const n = normalize(spec);
      const c = conflictOf(owner, n); if (c) throw new ListenerError(c);
      desired.set(owner, n);
      await reconcile();
      return statusOf(owner);
    }),
    unbind: (owner) => serial(async () => { if (desired.delete(owner)) await reconcile(); }),
    /** Écoute TCP brute (SMB, FTP…) : un seul propriétaire par port, `handler(socket, { clientIp, siteId })`. */
    validateTcp(owner, spec) { const t = normalizeTcp(spec); const c = tcpConflictOf(owner, t); if (c) throw new ListenerError(c); return { ok: true }; },
    bindTcp: (owner, spec) => serial(async () => {
      const t = normalizeTcp(spec);
      const c = tcpConflictOf(owner, t); if (c) throw new ListenerError(c);
      if (desired.has(owner) || udpDesired.has(owner)) throw new ListenerError('INVALID_INPUT');
      tcpDesired.set(owner, t);
      await reconcile();
      return statusOf(owner);
    }),
    unbindTcp: (owner) => serial(async () => { if (tcpDesired.delete(owner)) await reconcile(); }),
    /** Écoute UDP (TFTP…) : un seul propriétaire par port, `handler(datagram, rinfo, { clientIp, siteId, send(buf), openSession() })`. */
    validateUdp(owner, spec) { const t = normalizeUdp(spec); const c = udpConflictOf(owner, t); if (c) throw new ListenerError(c); return { ok: true }; },
    bindUdp: (owner, spec) => serial(async () => {
      const t = normalizeUdp(spec);
      const c = udpConflictOf(owner, t); if (c) throw new ListenerError(c);
      if (desired.has(owner) || tcpDesired.has(owner)) throw new ListenerError('INVALID_INPUT');
      udpDesired.set(owner, t);
      await reconcile();
      return statusOf(owner);
    }),
    unbindUdp: (owner) => serial(async () => { if (udpDesired.delete(owner)) await reconcile(); }),
    /** Retente les ports qui ont échoué (job de santé). */
    retry: (owner) => serial(async () => { if (desired.has(owner) || tcpDesired.has(owner) || udpDesired.has(owner)) await reconcile(); return statusOf(owner); }),
    status: statusOf,
    /** Connexions actives d'un site (somme des serveurs qui le portent). */
    connections(owner) {
      let n = 0;
      for (const e of servers.values()) if (e.sites.has(owner)) for (const c of e.perIp.values()) n += c;
      return n;
    },
    /** Publie la réponse d'un défi HTTP-01. Lève `ListenerError` si le port 80 ne peut pas répondre. */
    setChallenge: (token, keyAuthorization) => serial(async () => {
      if (!/^[A-Za-z0-9_-]{1,256}$/.test(String(token)) || !/^[A-Za-z0-9_.-]{1,600}$/.test(String(keyAuthorization))) throw new ListenerError('INVALID_INPUT');
      const p = pol();
      if (acmePort < p.minPort || acmePort > p.maxPort || p.denyPorts.includes(acmePort)) throw new ListenerError('PORT_DENIED');
      for (const t of tcpDesired.values()) if (t.port === acmePort) throw new ListenerError('PORT_PROTOCOL_MISMATCH');
      for (const d of desired.values()) if (d.httpsPort === acmePort) throw new ListenerError('PORT_PROTOCOL_MISMATCH');
      challenges.set(String(token), String(keyAuthorization));
      await reconcile();
      if (!servers.get(`http:${acmePort}`)?.listening) {
        challenges.delete(String(token));
        await reconcile();
        throw new ListenerError(failures.get('acme') ?? 'BIND_FAILED');
      }
    }),
    clearChallenge: (token) => serial(async () => { if (challenges.delete(String(token))) await reconcile(); }),
    closeAll: () => serial(async () => { challenges.clear(); desired.clear(); tcpDesired.clear(); udpDesired.clear(); await reconcile(); }),
    /** Ports d'écoute effectivement ouverts (diagnostic admin). */
    listening: () => [...servers.values()].filter((e) => e.listening).map((e) => ({ proto: e.proto, port: e.port, address: e.address, sites: e.sites.size })),
    /** Service limité à un module : les propriétaires sont préfixés, un module ne voit ni ne touche les sites des autres. */
    forModule(moduleId) {
      const key = (id) => `${moduleId}:${String(id)}`;
      return {
        validate: (id, spec) => self.validate(key(id), spec),
        bind: (id, spec) => self.bind(key(id), spec),
        unbind: (id) => self.unbind(key(id)),
        validateTcp: (id, spec) => self.validateTcp(key(id), spec),
        bindTcp: (id, spec) => self.bindTcp(key(id), spec),
        unbindTcp: (id) => self.unbindTcp(key(id)),
        validateUdp: (id, spec) => self.validateUdp(key(id), spec),
        bindUdp: (id, spec) => self.bindUdp(key(id), spec),
        unbindUdp: (id) => self.unbindUdp(key(id)),
        retry: (id) => self.retry(key(id)),
        status: (id) => self.status(key(id)),
        connections: (id) => self.connections(key(id)),
      };
    },
  };
  return self;
}
