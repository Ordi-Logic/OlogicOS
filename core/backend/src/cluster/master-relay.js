/**
 * Relais entre maîtres : un maître en veille sert l'interface lui-même et transmet `/api`, `/mcp` et `/socket.io` au maître actif, en flux.
 * Transport : canal TLS du maître actif (port satellite, certificat épinglé), chemins `/relay/…` ; son port web n'a pas à être joignable.
 * Authentification : signature HMAC dérivée de la clé maître, que seuls les nœuds maîtres possèdent (un satellite ordinaire est refusé).
 * JWT, rôles, 2FA et audit restent appliqués par le maître actif ; l'adresse du navigateur n'est crue que sur ce chemin signé.
 */
import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { normalizeFingerprint } from '../satellites/tls.js';

export const RELAY_PREFIX = '/relay';
export const RELAY_PATH = /^\/(api|mcp|socket\.io)(\/|$|\?)/;
const HEADER = 'x-ologicos-relay';
const MAX_SKEW_MS = 5 * 60_000; // horloges des nœuds ; le tunnel TLS épinglé empêche déjà la capture
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection']);
const STRIP = /^(x-forwarded-.*|forwarded|x-real-ip|x-ologicos-(relay|user).*)$/;

const relayKey = (masterKey) => Buffer.from(hkdfSync('sha256', Buffer.from(masterKey, 'hex'), 'ologicos', 'master-relay', 32));
const macOf = (key, body, method, url) => createHmac('sha256', key).update(`${body}\n${method}\n${url}`).digest('base64url');

/** Jeton de relais d'UNE requête : nœud, adresse et protocole (http/https) du client, hôte du maître actif vu par le relais ; lié à la méthode et à l'URL. */
export function signRelay({ masterKey, nodeId, ip, via, proto = 'http', method, url, now = Date.now() }) {
  const body = Buffer.from(JSON.stringify({ n: nodeId, ip, via, p: proto, t: now, r: randomBytes(6).toString('hex') })).toString('base64url');
  return `${body}.${macOf(relayKey(masterKey), body, method, url)}`;
}
export function verifyRelay({ masterKey, token, method, url, now = Date.now() }) {
  if (typeof token !== 'string' || token.length > 2000) return null;
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const a = Buffer.from(mac); const b = Buffer.from(macOf(relayKey(masterKey), body, method, url));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof p.n !== 'string' || !net.isIP(p.ip) || Math.abs(now - p.t) > MAX_SKEW_MS) return null;
    return { nodeId: p.n, ip: p.ip, via: typeof p.via === 'string' ? p.via : null, proto: p.p === 'https' ? 'https' : 'http' };
  } catch { return null; }
}

/** Connexion TLS remise à HTTP seulement APRÈS le contrôle de l'empreinte : ces requêtes portent les jetons des utilisateurs. */
function connectPinned({ url, fingerprint }, cb) {
  const u = new URL(url); const host = u.hostname.replace(/^\[|\]$/g, ''); const pin = fingerprint ? normalizeFingerprint(fingerprint) : null;
  let settled = false; const done = (e, s) => { if (settled) return; settled = true; clearTimeout(timer); cb(e, s); };
  const sock = tls.connect({ host, port: Number(u.port) || 443, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: !pin, minVersion: 'TLSv1.2' }, () => {
    if (pin) {
      const raw = sock.getPeerCertificate(false)?.raw;
      const got = Buffer.from(raw ? `sha256:${createHash('sha256').update(raw).digest('hex')}` : '');
      if (got.length !== pin.length || !timingSafeEqual(got, Buffer.from(pin))) { sock.destroy(); return done(Object.assign(new Error('FINGERPRINT_MISMATCH'), { code: 'FINGERPRINT_MISMATCH' })); }
    }
    return done(null, sock);
  });
  const timer = setTimeout(() => { sock.destroy(); done(new Error('TIMEOUT')); }, 5000);
  sock.on('error', (e) => done(e));
}

/** Côté veille. `target()` → `{ url, fingerprint }` du maître actif, ou null pendant une bascule. */
export function createRelayClient({ target, masterKey, nodeId, log = console }) {
  let agent = null; let agentFor = '';
  const live = new Set(); // WebSocket en cours : coupés à la fermeture (sinon l'arrêt du serveur les attendrait)
  const agentOf = (t) => {
    const k = `${t.url}|${t.fingerprint}`;
    if (agentFor !== k) {
      agent?.destroy();
      agent = new https.Agent({ keepAlive: true, maxFreeSockets: 16 });
      agent.createConnection = (_o, cb) => { connectPinned(t, cb); };
      agentFor = k;
    }
    return agent;
  };
  const headersFor = (req, t, ip, proto) => {
    const drop = new Set(String(req.headers.connection ?? '').toLowerCase().split(',').map((s) => s.trim()).filter((s) => s !== 'upgrade'));
    const h = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !STRIP.test(k) && !drop.has(k)) h[k] = v;
    h[HEADER] = signRelay({ masterKey, nodeId, ip, via: new URL(t.url).hostname, proto, method: req.method, url: req.url });
    return h;
  };
  const open = (req, t, ip, proto, extra = {}) => {
    const u = new URL(t.url);
    return https.request({ host: u.hostname, port: Number(u.port) || 443, method: req.method, path: `${RELAY_PREFIX}${req.url}`, headers: { ...headersFor(req, t, ip, proto), ...extra } , agent: agentOf(t), setHost: false });
  };
  const switching = JSON.stringify({ error: 'MASTER_SWITCHING', message: 'MASTER_SWITCHING' });
  const clientIp = (ip) => String(ip ?? '').replace(/^::ffff:/, '') || '0.0.0.0';

  return {
    http(req, res, ip, proto = 'http') {
      const fail = () => { if (res.headersSent) return res.destroy(); res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'retry-after': '3', 'cache-control': 'no-store' }); return res.end(switching); };
      const t = target();
      if (!t) { req.resume(); return fail(); }
      const up = open(req, t, clientIp(ip), proto);
      up.on('response', (r) => {
        const h = {}; for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k)) h[k] = v;
        res.writeHead(r.statusCode, h); r.pipe(res); r.on('error', () => res.destroy());
        res.flushHeaders?.();
      });
      up.on('error', (e) => { log.debug?.({ code: e.code }, 'Relais vers le maître actif impossible'); req.unpipe(up); req.resume(); fail(); });
      res.on('close', () => { if (!res.writableFinished) up.destroy(); }); // navigateur parti : le maître actif interrompt aussi
      req.pipe(up);
      return undefined;
    },
    upgrade(req, socket, head, ip) {
      const refuse = () => { if (socket.writable) socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); };
      socket.on('error', () => socket.destroy());
      const t = target(); if (!t) return refuse();
      const up = open(req, t, clientIp(ip), 'http', { connection: 'Upgrade', upgrade: 'websocket' });
      up.on('upgrade', (r, peer, first) => {
        socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
        if (first.length) socket.write(first);
        if (head.length) peer.write(head);
        peer.setTimeout(0); socket.setTimeout(0); peer.setNoDelay(true); socket.setNoDelay(true);
        peer.on('error', () => socket.destroy()); peer.on('close', () => socket.destroy()); socket.on('close', () => peer.destroy());
        live.add(socket); socket.on('close', () => live.delete(socket));
        peer.pipe(socket); socket.pipe(peer);
      });
      up.on('response', (r) => { r.resume(); refuse(); });
      up.on('error', refuse);
      return up.end();
    },
    close() { for (const s of live) s.destroy(); live.clear(); agent?.destroy(); agent = null; agentFor = ''; },
  };
}

/**
 * Côté actif : traite les chemins `/relay/…` du canal TLS en les remettant au serveur web local, comme une requête directe du navigateur.
 * `server` = serveur HTTP de Fastify (et de la passerelle Socket.io des utilisateurs). Retourne true si la requête est prise en charge.
 */
export function createRelayServer({ masterKey, mayRelay, server }) {
  const admitted = new Map(); // nodeId → expiration (évite une lecture en base par requête)
  async function admit(req) {
    const url = req.url.slice(RELAY_PREFIX.length);
    const p = RELAY_PATH.test(url) ? verifyRelay({ masterKey, token: req.headers[HEADER], method: req.method, url }) : null;
    if (!p) return null;
    if (!(admitted.get(p.nodeId) > Date.now())) {
      if (!(await mayRelay(p.nodeId).catch(() => false))) return null;
      admitted.set(p.nodeId, Date.now() + 10_000);
    }
    // Une connexion HTTP/1.1 ne porte qu'une requête à la fois : son adresse distante devient celle du navigateur annoncée par le relais.
    Object.defineProperty(req.socket, 'remoteAddress', { value: p.ip, configurable: true });
    Object.defineProperty(req.socket, 'encrypted', { value: p.proto === 'https', configurable: true }); // protocole vu par le navigateur (URL de retour OIDC), pas celui du relais
    for (const k of Object.keys(req.headers)) if (STRIP.test(k)) delete req.headers[k];
    req.url = url; req.relay = p;
    return p;
  }
  const mine = (req) => typeof req.url === 'string' && req.url.startsWith(`${RELAY_PREFIX}/`);
  return {
    request(req, res) {
      if (!mine(req)) return false;
      admit(req).then((ok) => { if (ok) server.emit('request', req, res); else { req.resume(); res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); } }, () => res.destroy());
      return true;
    },
    upgrade(req, socket, head) {
      if (!mine(req)) return false;
      socket.on('error', () => socket.destroy());
      admit(req).then((ok) => { if (ok) server.emit('upgrade', req, socket, head); else socket.destroy(); }, () => socket.destroy());
      return true;
    },
  };
}
