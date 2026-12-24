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

/** Liste de maîtres reçue du maître (jamais d'une autre source) : adresses `https://` avec empreinte à épingler, 10 au plus. */
export function cleanMasters(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list.slice(0, 10) : []) {
    try { const fingerprint = normalizeFingerprint(m.fingerprint); if (fingerprint) out.push({ url: checkMasterUrl(m.url), fingerprint }); } catch { /* entrée invalide ignorée */ }
  }
  return out;
}

/**
 * Agent satellite : connexion SORTANTE vers le maître actif, enrôlement (jeton à usage unique → jeton de session stocké en 0600),
 * heartbeat, reconnexion automatique. Aucun port d'écoute, aucune base de données.
 * Plusieurs maîtres : le maître transmet la liste de tous les maîtres ; si la connexion tombe, l'agent les essaie tour à tour (seul le maître
 * actif ouvre son canal). Le jeton de session vaut pour tous (même base). L'adresse d'enrôlement reste toujours essayée.
 */
export function createSatelliteAgent({ masterUrl, enrollToken = '', dataDir, version = null, log = console, masterFingerprint = '', ioClient = defaultIo, heartbeatMs = 10_000, extra = () => ({}), retry = {} }) {
  const origin = checkMasterUrl(masterUrl);
  if (masterFingerprint) createPinnedAgent(masterFingerprint); // échoue tôt si l'empreinte est mal formée
  const home = { url: origin, fingerprint: masterFingerprint ? normalizeFingerprint(masterFingerprint) : null };
  const R = { nextMs: 1000, minMs: 2000, maxMs: 30_000, multiMaxMs: 10_000, ...retry };
  const hostInfo = { hostname: os.hostname(), platform: os.platform(), arch: os.arch(), node: process.version };
  let socket = null; let timer = null; let retryTimer = null; let fellBack = false; let useEnroll = false; let stopped = true; let state = readState(dataDir);
  if (state && state.masterUrl !== origin) state = null; // le jeton de session ne vaut que pour l'installation qui l'a émis
  let masters = cleanMasters(state?.masters); let local = null; let index = 0; let failures = 0;

  const onHello = []; const onBye = [];
  const handlers = new Map(); // événements maître → satellite (ack) : runJob, instanceGone…
  const status = { connected: false, enrolled: Boolean(state?.token), lastError: null, master: null };
  const save = () => writeSecretFile(stateFile(dataDir), JSON.stringify(state));
  const same = (a, b) => a && b && a.url === b.url && (a.fingerprint ?? null) === (b.fingerprint ?? null);

  /** Maîtres à essayer, dans l'ordre : celui de ce même processus s'il est actif, le dernier valide, l'adresse d'enrôlement, les autres. */
  function candidates() {
    if (local) return [local];
    if (!state?.token || useEnroll) return [home]; // le jeton d'enrôlement n'est présenté qu'à l'adresse choisie par l'administrateur
    const all = [...(state.last && [home, ...masters].some((m) => same(m, state.last)) ? [state.last] : []), home, ...masters];
    return all.filter((m, i) => all.findIndex((x) => same(x, m)) === i);
  }
  function schedule() {
    if (stopped) return;
    const n = candidates().length; failures++;
    // Un tour rapide des maîtres connus, puis des essais de plus en plus espacés.
    const round = Math.floor(failures / n);
    const delay = round === 0 || local ? R.nextMs : Math.min(R.minMs * 2 ** (round - 1), n > 1 ? R.multiMaxMs : R.maxMs);
    clearTimeout(retryTimer); retryTimer = setTimeout(connect, delay * (0.8 + Math.random() * 0.4));
  }
  function bye() { if (!status.connected) return; status.connected = false; for (const fn of onBye) Promise.resolve(fn()).catch(() => {}); }

  function connect() {
    if (stopped) return;
    clearTimeout(retryTimer);
    const list = candidates(); const target = list[index % list.length];
    const auth = state?.token && !useEnroll ? { token: state.token } : { enrollToken };
    const pinned = createPinnedAgent(target.fingerprint);
    const s = ioClient(`${target.url}/satellite`, { path: '/socket.io', auth, reconnection: false, forceNew: true, timeout: 10_000, transports: ['websocket'], ...(pinned ? { agent: pinned } : {}) });
    socket = s;
    const mine = () => s === socket && !stopped;
    s.on('enrolled', ({ token }) => {
      if (typeof token !== 'string') return;
      state = { masterUrl: origin, token }; masters = []; useEnroll = false;
      save(); // les reconnexions utilisent désormais le jeton de session
      status.enrolled = true;
      log.info?.('Satellite enrôlé auprès du maître.');
    });
    s.on('masters', (m) => learn(m));
    for (const [name, fn] of handlers) {
      s.on(name, async (msg, ack) => {
        let out;
        try { out = await fn(msg); } catch (e) { out = { ok: false, error: String(e?.message ?? 'ERROR').slice(0, 300), ...(typeof e?.code === 'string' && /^[A-Za-z_]{1,40}$/.test(e.code) ? { code: e.code } : {}) }; }
        if (typeof ack === 'function') ack(out);
      });
    }
    s.on('hello', (h) => {
      if (!mine()) return;
      status.connected = true; status.lastError = null; status.master = target.url; failures = 0;
      if (Array.isArray(h?.masters)) learn(h.masters);
      if (!local && state && !same(state.last, target)) { state = { ...state, last: target }; save(); }
      index = 0; // la liste commence désormais par ce maître
      log.info?.('Connecté au maître.'); beat(); for (const fn of onHello) Promise.resolve(fn()).catch(() => {});
    });
    s.on('disconnect', () => { if (!mine()) return; bye(); schedule(); });
    s.on('connect_error', (e) => {
      if (!mine()) return;
      bye();
      status.lastError = e?.message === 'unauthorized' ? 'unauthorized' : /FINGERPRINT_MISMATCH/.test(`${e?.message} ${e?.description?.message ?? ''} ${e?.description ?? ''}`) ? 'fingerprint_mismatch' : 'unreachable';
      log.warn?.(`Connexion au maître impossible (${status.lastError}).`);
      s.disconnect();
      // Repli (une seule fois) : jeton de session refusé (état obsolète d'une installation précédente, satellite recréé) alors qu'un
      // jeton d'enrôlement est fourni → on tente l'enrôlement. S'il échoue aussi (déjà consommé), on revient au jeton de session.
      if (status.lastError === 'unauthorized' && same(target, home)) {
        if (auth.token && enrollToken && !fellBack) {
          fellBack = true; useEnroll = true; index = 0;
          log.warn?.('Jeton de session refusé : tentative d\'enrôlement avec OLOGICOS_ENROLL_TOKEN.');
          clearTimeout(retryTimer); retryTimer = setTimeout(connect, 500);
          return;
        }
        if (auth.enrollToken && state?.token) useEnroll = false;
      }
      index++; schedule();
    });
  }
  function learn(list) {
    const next = cleanMasters(list);
    if (JSON.stringify(next) === JSON.stringify(masters) || !state) return;
    masters = next; state = { ...state, masters }; save();
    log.info?.(`Maîtres connus : ${masters.length}.`);
  }
  /** Maître de ce même processus (maître secondaire devenu actif) : l'agent s'y connecte aussitôt ; `null` : retour à la liste. */
  function setLocal(target) {
    if (same(local, target) || (!local && !target)) return;
    local = target ?? null; index = 0; failures = 0;
    if (stopped) return;
    const old = socket; socket = null; bye(); old?.disconnect();
    connect();
  }

  function start() {
    if (!state?.token && !enrollToken) throw new Error('Aucun jeton : définissez OLOGICOS_ENROLL_TOKEN (copié depuis la console maître)');
    stopped = false;
    connect();
    timer = setInterval(beat, heartbeatMs); timer.unref?.();
    return api;
  }
  const beat = () => { if (socket?.connected) socket.emit('heartbeat', { version, ...extra(), hostInfo: { ...hostInfo, address: detectNodeAddress({ advertise: process.env.OLOGICOS_ADVERTISE_HOST }) } }); };
  function stop() { stopped = true; clearInterval(timer); clearTimeout(retryTimer); const old = socket; socket = null; bye(); old?.disconnect(); }
  /** Appel au maître avec accusé (ex. accès base) ; erreur générique si le lien est coupé. */
  const call = async (event, payload, timeoutMs = 15_000) => {
    if (!socket?.connected) throw new Error('SATELLITE_LINK_DOWN');
    return socket.timeout(timeoutMs).emitWithAck(event, payload).catch(() => { throw new Error('SATELLITE_LINK_DOWN'); });
  };
  /** Message sans accusé vers le maître (événements) ; ignoré si le lien est coupé. */
  const send = (event, payload) => { if (socket?.connected) socket.emit(event, payload); };
  const api = { onConnected: (fn) => onHello.push(fn), onDisconnected: (fn) => onBye.push(fn), handle: (name, fn) => handlers.set(name, fn), call, send, start, stop, beat, setLocal, home, status, get masters() { return masters; }, get socket() { return socket; }, hasState: () => existsSync(stateFile(dataDir)) };
  return api;
}
