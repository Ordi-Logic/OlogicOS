import { createHash, timingSafeEqual } from 'node:crypto';
import { detectNodeAddress } from '../exposure/node-address.js';
import { existsSync, readFileSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import path from 'node:path';
import { io as defaultIo } from 'socket.io-client';
import { writeSecretFile } from '../bootstrap/autoSecrets.js';
import { normalizeFingerprint } from '../satellites/tls.js';

/** Le canal satellite est toujours chiffré : `https://` exigé (jetons et secrets d'instance circulent sur ce lien). */
export function checkMasterUrl(masterUrl) {
  let u;
  try { u = new URL(masterUrl); } catch { throw new Error('OLOGICOS_MASTER_URL invalide'); }
  if (u.protocol !== 'https:') throw new Error('OLOGICOS_MASTER_URL doit être https:// (port du canal satellite, 3001 par défaut)');
  return u.origin;
}

/**
 * Agent HTTPS qui épingle l'empreinte SHA-256 du certificat du maître. La poignée de main TLS est contrôlée avant tout octet
 * applicatif : jetons et messages ne partent que dans le tunnel déjà authentifié (les en-têtes d'upgrade ne contiennent aucun secret).
 * Sans empreinte, la validation standard (CA système) s'applique.
 */
export function createPinnedAgent(fingerprint) {
  const pin = fingerprint ? normalizeFingerprint(fingerprint) : null;
  if (fingerprint && !pin) throw new Error('OLOGICOS_MASTER_FINGERPRINT invalide (sha256:<64 hexadécimaux>)');
  if (!pin) return undefined;
  const agent = new https.Agent({ keepAlive: false });
  agent.createConnection = (options, cb) => {
    const sock = tls.connect({ ...options, rejectUnauthorized: false, minVersion: 'TLSv1.2', servername: net.isIP(options.host) ? undefined : options.host });
    let done = false;
    sock.once('secureConnect', () => {
      const raw = sock.getPeerCertificate(false)?.raw;
      const got = raw ? `sha256:${createHash('sha256').update(raw).digest('hex')}` : '';
      const ok = got.length === pin.length && timingSafeEqual(Buffer.from(got), Buffer.from(pin));
      if (!ok) { done = true; const e = new Error('FINGERPRINT_MISMATCH'); e.code = 'FINGERPRINT_MISMATCH'; sock.destroy(e); }
    });
    if (cb) sock.once('error', (e) => { if (!done) cb(e); });
    return sock;
  };
  return agent;
}

const stateFile = (dataDir) => path.join(dataDir, 'secrets', 'satellite.json');
function readState(dataDir) { try { return JSON.parse(readFileSync(stateFile(dataDir), 'utf8')); } catch { return null; } }

/**
 * Agent satellite : connexion SORTANTE vers le maître, enrôlement (jeton à usage unique → jeton de session stocké en 0600),
 * heartbeat, reconnexion automatique. Aucun port d'écoute, aucune base de données.
 */
export function createSatelliteAgent({ masterUrl, enrollToken = '', dataDir, version = null, log = console, masterFingerprint = '', ioClient = defaultIo, heartbeatMs = 10_000 }) {
  const origin = checkMasterUrl(masterUrl);
  const pinnedAgent = createPinnedAgent(masterFingerprint);
  const hostInfo = { hostname: os.hostname(), platform: os.platform(), arch: os.arch(), node: process.version };
  let socket = null; let timer = null; let fellBack = false; let state = readState(dataDir);
  if (state && state.masterUrl !== origin) state = null; // le jeton de session ne vaut que pour le maître qui l'a émis

  const onHello = []; const onBye = [];
  const handlers = new Map(); // événements maître → satellite (ack) : runJob, instanceGone…
  const status = { connected: false, enrolled: Boolean(state?.token), lastError: null };

  function start() {
    const auth = state?.token ? { token: state.token } : { enrollToken };
    if (!auth.token && !auth.enrollToken) throw new Error('Aucun jeton : définissez OLOGICOS_ENROLL_TOKEN (copié depuis la console maître)');
    socket = ioClient(`${origin}/satellite`, { path: '/socket.io', auth, reconnection: true, reconnectionDelay: 2000, reconnectionDelayMax: 30_000, transports: ['websocket'], ...(pinnedAgent ? { agent: pinnedAgent } : {}) });
    socket.on('enrolled', ({ token }) => {
      if (typeof token !== 'string') return;
      state = { masterUrl: origin, token };
      writeSecretFile(stateFile(dataDir), JSON.stringify(state));
      socket.auth = { token }; // les reconnexions utilisent désormais le jeton de session
      status.enrolled = true;
      log.info?.('Satellite enrôlé auprès du maître.');
    });
    for (const [name, fn] of handlers) {
      socket.on(name, async (msg, ack) => {
        let out;
        try { out = await fn(msg); } catch (e) { out = { ok: false, error: String(e?.message ?? 'ERROR').slice(0, 300), ...(typeof e?.code === 'string' && /^[A-Za-z_]{1,40}$/.test(e.code) ? { code: e.code } : {}) }; }
        if (typeof ack === 'function') ack(out);
      });
    }
    socket.on('hello', () => { status.connected = true; status.lastError = null; log.info?.('Connecté au maître.'); beat(); for (const fn of onHello) Promise.resolve(fn()).catch(() => {}); });
    socket.on('disconnect', () => { status.connected = false; for (const fn of onBye) Promise.resolve(fn()).catch(() => {}); });
    socket.on('connect_error', (e) => {
      status.connected = false; status.lastError = e?.message === 'unauthorized' ? 'unauthorized' : /FINGERPRINT_MISMATCH/.test(`${e?.message} ${e?.description?.message ?? ''} ${e?.description ?? ''}`) ? 'fingerprint_mismatch' : 'unreachable';
      log.warn?.(`Connexion au maître impossible (${status.lastError}).`);
      if (status.lastError !== 'unauthorized' || !socket) return;
      // Repli (une seule fois) : jeton de session refusé (état obsolète d'une installation précédente, satellite recréé) alors qu'un
      // jeton d'enrôlement est fourni → on tente l'enrôlement. S'il échoue aussi (déjà consommé), on revient au jeton de session.
      if (socket.auth?.token && enrollToken && !fellBack) {
        fellBack = true;
        socket.auth = { enrollToken };
        setTimeout(() => socket?.connect(), 500).unref?.(); // un refus de middleware ne déclenche pas la reconnexion automatique
        log.warn?.('Jeton de session refusé : tentative d\'enrôlement avec OLOGICOS_ENROLL_TOKEN.');
      } else if (socket.auth?.enrollToken && state?.token) {
        socket.auth = { token: state.token };
      }
    });
    timer = setInterval(beat, heartbeatMs); timer.unref?.();
    return api;
  }
  const beat = () => { if (socket?.connected) socket.emit('heartbeat', { version, hostInfo: { ...hostInfo, address: detectNodeAddress({ advertise: process.env.OLOGICOS_ADVERTISE_HOST }) } }); };
  function stop() { clearInterval(timer); socket?.disconnect(); socket = null; }
  /** Appel au maître avec accusé (ex. accès base) ; erreur générique si le lien est coupé. */
  const call = async (event, payload, timeoutMs = 15_000) => {
    if (!socket?.connected) throw new Error('SATELLITE_LINK_DOWN');
    return socket.timeout(timeoutMs).emitWithAck(event, payload).catch(() => { throw new Error('SATELLITE_LINK_DOWN'); });
  };
  /** Message sans accusé vers le maître (événements) ; ignoré si le lien est coupé. */
  const send = (event, payload) => { if (socket?.connected) socket.emit(event, payload); };
  const api = { onConnected: (fn) => onHello.push(fn), onDisconnected: (fn) => onBye.push(fn), handle: (name, fn) => handlers.set(name, fn), call, send, start, stop, status, get socket() { return socket; }, hasState: () => existsSync(stateFile(dataDir)) };
  return api;
}
