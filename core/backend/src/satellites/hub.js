/**
 * Hub maître : espace de noms Socket.io `/satellite`, distinct de la passerelle utilisateur (JWT jamais accepté ici,
 * jeton de satellite jamais accepté ailleurs). Le satellite se connecte en SORTANT : aucun port à ouvrir sur son site.
 * Handshake : `auth: { enrollToken }` (première connexion, usage unique) ou `auth: { token }` (session).
 * Les erreurs de handshake sont génériques (`unauthorized`) : aucun détail sur la raison, aucun jeton journalisé.
 */
import { dec, enc } from './wire.js';

const HEARTBEAT_MS = 10_000;
const OFFLINE_AFTER_MS = HEARTBEAT_MS * 3;
const MAX_FAILS = 10; // essais d'authentification échoués par adresse et par minute

export function createSatelliteHub({ io, service, bus, license, log, version = null, clock = () => Date.now(), registry = null, dbGateway = null }) {
  const nsp = io.of('/satellite');
  const sockets = new Map(); // satelliteId -> socket
  const fails = new Map(); // ip -> { n, reset }

  const throttled = (ip) => {
    const f = fails.get(ip);
    if (!f || f.reset < clock()) return false;
    return f.n >= MAX_FAILS;
  };
  const fail = (ip) => {
    const f = fails.get(ip);
    if (!f || f.reset < clock()) fails.set(ip, { n: 1, reset: clock() + 60_000 });
    else f.n++;
  };

  nsp.use(async (socket, next) => {
    const ip = socket.handshake.address;
    try {
      if (throttled(ip)) throw new Error('throttled');
      const { enrollToken, token } = socket.handshake.auth ?? {};
      if (typeof enrollToken === 'string') {
        if (!license.hasFeature('satellites')) throw new Error('license');
        const r = await service.enroll(enrollToken);
        if (!r) throw new Error('auth');
        socket.data = { satellite: r.satellite, sessionToken: r.sessionToken, enrolled: true };
      } else {
        const s = await service.authenticate(token);
        if (!s) throw new Error('auth');
        socket.data = { satellite: s };
      }
      next();
    } catch {
      fail(ip);
      next(new Error('unauthorized'));
    }
  });

  nsp.on('connection', (socket) => {
    const id = String(socket.data.satellite._id);
    const name = socket.data.satellite.name;
    sockets.get(id)?.disconnect(true); // une seule session par satellite
    sockets.set(id, socket);
    if (socket.data.enrolled) socket.emit('enrolled', { id, token: socket.data.sessionToken }); // seule fois où le jeton de session transite
    socket.data.sessionToken = undefined;
    socket.emit('hello', { id, name, masterVersion: version, heartbeatMs: HEARTBEAT_MS });
    service.touch(id, { status: 'online', lastSeenAt: new Date(clock()) }).catch(() => {});
    bus.emit({ type: 'core.satellite.online', severity: 'info', payload: { satelliteId: id, name } });
    log.info?.({ satelliteId: id }, 'Satellite connecté');

    socket.on('heartbeat', (info) => {
      const set = { lastSeenAt: new Date(clock()), status: 'online' };
      if (typeof info?.version === 'string') set.version = info.version.slice(0, 40);
      if (info?.hostInfo && typeof info.hostInfo === 'object') {
        const h = info.hostInfo;
        set.hostInfo = { hostname: String(h.hostname ?? '').slice(0, 100), platform: String(h.platform ?? '').slice(0, 30), arch: String(h.arch ?? '').slice(0, 20), node: String(h.node ?? '').slice(0, 20) };
      }
      service.touch(id, set).catch(() => {});
    });

    // Journal d'état des modules : relayé tel quel sur le bus du maître (incident-center, automation, Socket.io… inchangés).
    socket.on('event', async (ev) => {
      try {
        if (!ev || typeof ev.type !== 'string' || typeof ev.moduleId !== 'string' || ev.type.length > 120) return;
        const manifest = registry?.get(ev.moduleId)?.manifest;
        if (!manifest?.events?.includes(ev.type)) return;
        if (ev.instanceId != null && !(await dbGateway?.owns(id, ev.instanceId, ev.moduleId))) return;
        if (ev.instanceId == null && !(await dbGateway?.hostedModules(id))?.has(ev.moduleId)) return;
        const payload = ev.payload && typeof ev.payload === 'object' && JSON.stringify(ev.payload).length <= 65_536 ? ev.payload : {};
        const severity = ['info', 'warning', 'error', 'critical'].includes(ev.severity) ? ev.severity : undefined;
        bus.emit({ type: ev.type, payload, moduleId: ev.moduleId, instanceId: ev.instanceId ?? null, severity, persist: ev.persist === true });
      } catch (e) { log.warn?.({ satelliteId: id, err: e.message }, 'Événement de satellite ignoré'); }
    });

    // Accès base de données par procuration (le satellite n'a pas de MongoDB) : cf. db-gateway.js.
    socket.on('db', async (msg, ack) => {
      if (typeof ack !== 'function') return;
      ack(dbGateway ? await dbGateway.handle(id, msg) : { ok: false, code: 'UNAVAILABLE' });
    });

    socket.on('disconnect', () => {
      if (sockets.get(id) !== socket) return; // remplacé par une session plus récente
      sockets.delete(id);
      service.touch(id, { status: 'offline' }).catch(() => {});
      bus.emit({ type: 'core.satellite.offline', severity: 'warning', payload: { satelliteId: id, name } });
      log.info?.({ satelliteId: id }, 'Satellite déconnecté');
    });
  });

  return {
    isOnline: (id) => sockets.has(String(id)),
    /** Exécute le handler d'un job de module sur le satellite ; retourne son résultat ou lève une erreur générique. */
    async runJob(satelliteId, { moduleId, jobId, handler, instance, timeoutMs, signal }) {
      const socket = sockets.get(String(satelliteId));
      if (!socket) throw new Error('SATELLITE_OFFLINE');
      if (signal?.aborted) throw new Error('ABORTED');
      const res = await socket.timeout(timeoutMs + 5000).emitWithAck('runJob', { moduleId, jobId, handler, instance: enc(instance), timeoutMs }).catch(() => { throw new Error('SATELLITE_TIMEOUT'); });
      if (!res?.ok) throw new Error(String(res?.error ?? 'SATELLITE_ERROR').slice(0, 300));
      return res.result === undefined ? undefined : dec(res.result);
    },
    /** Exécute le handler MCP (outil ou ressource) d'un module sur le satellite. Les erreurs du handler remontent avec leur message. */
    async callTool(satelliteId, { moduleId, handler, args, instance, principal, timeoutMs, signal }) {
      const socket = sockets.get(String(satelliteId));
      if (!socket) throw new Error('SATELLITE_OFFLINE');
      if (signal?.aborted) throw new Error('ABORTED');
      const res = await socket.timeout(timeoutMs + 5000).emitWithAck('callTool', { moduleId, handler, args: enc(args ?? {}), instance: enc(instance), principal, timeoutMs }).catch(() => { throw new Error('SATELLITE_TIMEOUT'); });
      if (!res?.ok) throw new Error(String(res?.error ?? 'SATELLITE_ERROR').slice(0, 300));
      return res.result === undefined ? undefined : dec(res.result);
    },
    /** Relaie une requête HTTP de module (déjà authentifiée et autorisée par le maître) vers le satellite qui porte l'instance. */
    async httpRelay(satelliteId, msg, { timeoutMs = 60_000 } = {}) {
      const socket = sockets.get(String(satelliteId));
      if (!socket) throw new Error('SATELLITE_OFFLINE');
      const res = await socket.timeout(timeoutMs).emitWithAck('httpRelay', { ...msg, instance: enc(msg.instance) }).catch(() => { throw new Error('SATELLITE_TIMEOUT'); });
      if (!res?.ok || !Number.isInteger(res.status) || typeof res.body !== 'string') throw new Error('SATELLITE_ERROR');
      return res;
    },
    /** Libère les ressources d'une instance côté satellite (désactivation, suppression, déplacement). */
    async instanceGone(satelliteId, { moduleId, instanceId, kind }) {
      const socket = sockets.get(String(satelliteId));
      if (!socket) return false;
      const res = await socket.timeout(5000).emitWithAck('instanceGone', { moduleId, instanceId, kind }).catch(() => null);
      return Boolean(res?.ok);
    },
    onlineIds: () => [...sockets.keys()],
    /** Coupe immédiatement la session d'un satellite (révocation, suppression). */
    disconnect(id) { const s = sockets.get(String(id)); if (s) { sockets.delete(String(id)); s.disconnect(true); } },
    offlineAfterMs: OFFLINE_AFTER_MS,
    close: () => { for (const s of sockets.values()) s.disconnect(true); sockets.clear(); },
  };
}
