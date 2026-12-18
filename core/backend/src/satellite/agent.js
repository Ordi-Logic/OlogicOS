import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as defaultIo } from 'socket.io-client';
import { writeSecretFile } from '../bootstrap/autoSecrets.js';

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|[^.]+$)/;

/** `ws(s)://` exige TLS hors réseau privé : sinon jeton et secrets d'instance circuleraient en clair sur Internet. */
export function checkMasterUrl(masterUrl, { insecure = false } = {}) {
  let u;
  try { u = new URL(masterUrl); } catch { throw new Error('OLOGICOS_MASTER_URL invalide'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('OLOGICOS_MASTER_URL doit être http(s)://');
  if (u.protocol === 'http:' && !insecure && !PRIVATE_HOST.test(u.hostname)) throw new Error('OLOGICOS_MASTER_URL doit utiliser https:// hors réseau privé (ou OLOGICOS_SATELLITE_INSECURE=1)');
  return u.origin;
}

const stateFile = (dataDir) => path.join(dataDir, 'secrets', 'satellite.json');
function readState(dataDir) { try { return JSON.parse(readFileSync(stateFile(dataDir), 'utf8')); } catch { return null; } }

/**
 * Agent satellite : connexion SORTANTE vers le maître, enrôlement (jeton à usage unique → jeton de session stocké en 0600),
 * heartbeat, reconnexion automatique. Aucun port d'écoute, aucune base de données.
 */
export function createSatelliteAgent({ masterUrl, enrollToken = '', dataDir, version = null, log = console, insecure = false, ioClient = defaultIo, heartbeatMs = 10_000 }) {
  const origin = checkMasterUrl(masterUrl, { insecure });
  const hostInfo = { hostname: os.hostname(), platform: os.platform(), arch: os.arch(), node: process.version };
  let socket = null; let timer = null; let state = readState(dataDir);
  if (state && state.masterUrl !== origin) state = null; // le jeton de session ne vaut que pour le maître qui l'a émis

  const onHello = []; const onBye = [];
  const handlers = new Map(); // événements maître → satellite (ack) : runJob, instanceGone…
  const status = { connected: false, enrolled: Boolean(state?.token), lastError: null };

  function start() {
    const auth = state?.token ? { token: state.token } : { enrollToken };
    if (!auth.token && !auth.enrollToken) throw new Error('Aucun jeton : définissez OLOGICOS_ENROLL_TOKEN (copié depuis la console maître)');
    socket = ioClient(`${origin}/satellite`, { path: '/socket.io', auth, reconnection: true, reconnectionDelay: 2000, reconnectionDelayMax: 30_000, transports: ['websocket'] });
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
      status.connected = false; status.lastError = e?.message === 'unauthorized' ? 'unauthorized' : 'unreachable';
      // Jeton de session refusé (révoqué) : inutile d'insister avec un jeton mort ; on garde l'état pour diagnostic.
      log.warn?.(`Connexion au maître impossible (${status.lastError}).`);
    });
    timer = setInterval(beat, heartbeatMs); timer.unref?.();
    return api;
  }
  const beat = () => { if (socket?.connected) socket.emit('heartbeat', { version, hostInfo }); };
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
