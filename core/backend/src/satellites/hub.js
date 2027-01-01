/**
 * Hub maître : espace de noms Socket.io `/satellite` sur un serveur TLS dédié (`io`), distinct de la passerelle utilisateur (`userIo`, vers laquelle seuls les événements `rt` autorisés sont relayés) (JWT jamais accepté ici,
 * jeton de satellite jamais accepté ailleurs). Le satellite se connecte en SORTANT : aucun port à ouvrir sur son site.
 * Handshake : `auth: { enrollToken }` (première connexion, usage unique) ou `auth: { token }` (session).
 * Les erreurs de handshake sont génériques (`unauthorized`) : aucun détail sur la raison, aucun jeton journalisé.
 */
import { dec, enc } from './wire.js';
import { createStorageLink } from './storage-link.js';

const HEARTBEAT_MS = 10_000;
const OFFLINE_AFTER_MS = HEARTBEAT_MS * 3;
const USER_WINDOW_MS = 24 * 3600_000; // un satellite n'émet que vers des utilisateurs qu'il a servis récemment
const MAX_RT_BYTES = 256 * 1024;
const MAX_FAILS = 10; // essais d'authentification échoués par adresse et par minute

export function createSatelliteHub({ io, userIo = null, service, bus, license, log, version = null, clock = () => Date.now(), registry = null, dbGateway = null, serviceGateway = null, getModulesSync = () => null, getMasters = () => null, staleInstances = null }) {
  const nsp = io.of('/satellite');
  const sockets = new Map(); // satelliteId -> socket
  const fails = new Map(); // ip -> { n, reset }
  const storage = createStorageLink({ getSocket: (sid) => sockets.get(String(sid)) });
  const served = new Map(); // satelliteId -> Map(userId -> dernier échange)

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
    socket.emit('hello', { id, name, masterVersion: version, heartbeatMs: HEARTBEAT_MS, masters: getMasters()?.current() ?? [] });
    service.touch(id, { status: 'online', lastSeenAt: new Date(clock()) }).catch(() => {});
    bus.emit({ type: 'core.satellite.online', severity: 'info', payload: { satelliteId: id, name } });
    log.info?.({ satelliteId: id }, 'Satellite connecté');

    storage.attach(socket, id);

    // Progression / résultat d'une mise à jour du satellite (il redémarre : l'état est renvoyé à chaque reconnexion). Valeurs bornées, jamais de détail brut.
    socket.on('updateStatus', (u) => {
      if (!u || typeof u !== 'object') return;
      const st = ['running', 'completed', 'failed', 'rolled_back'].includes(u.status) ? u.status : 'running';
      const lastUpdate = { step: String(u.step ?? '').slice(0, 30), status: st, percent: Math.min(100, Math.max(0, Number(u.percent) || 0)), to: typeof u.to === 'string' ? u.to.slice(0, 40) : null, code: typeof u.code === 'string' && /^[A-Za-z_]{1,40}$/.test(u.code) ? u.code : null, at: new Date(clock()) };
      service.touch(id, { lastUpdate }).catch(() => {});
      bus.transient?.[st === 'running' ? 'hold' : 'release'](`sat:${id}`);
      if (st !== 'running') bus.emit({ type: st === 'completed' ? 'core.satellite.updated' : 'core.satellite.update_failed', severity: st === 'completed' ? 'info' : 'warning', payload: { satelliteId: id, name, to: lastUpdate.to, status: st, code: lastUpdate.code } });
    });

    // Catalogue de modules : liste installée sur le satellite et résultat d'un lot (modules-sync.js, qui borne et valide les valeurs).
    socket.on('modulesState', (m) => getModulesSync()?.onState(id, name, m));
    socket.on('modulesResult', (m) => getModulesSync()?.onResult(id, m));

    socket.on('heartbeat', (info) => {
      const set = { lastSeenAt: new Date(clock()), status: 'online' };
      if (typeof info?.version === 'string') set.version = info.version.slice(0, 40);
      if (info?.hostInfo && typeof info.hostInfo === 'object') {
        const h = info.hostInfo;
        set.hostInfo = { hostname: String(h.hostname ?? '').slice(0, 100), platform: String(h.platform ?? '').slice(0, 30), arch: String(h.arch ?? '').slice(0, 20), node: String(h.node ?? '').slice(0, 20) };
        if (typeof h.address === 'string' && /^[a-z0-9.:-]{1,253}$/.test(h.address)) set.hostInfo.address = h.address;
      }
      service.touch(id, set).catch(() => {});
      if (getMasters()) Promise.resolve(getMasters().onHeartbeat(id, info?.master && typeof info.master === 'object' ? { capable: info.master.capable === true, rev: typeof info.master.rev === 'string' ? info.master.rev.slice(0, 64) : null } : null)).catch(() => {});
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

    // Reconnexion : le satellite annonce ce qu'il exécute ; le maître répond ce qu'il doit libérer (ordres perdus pendant la coupure).
    socket.on('reconcile', async (msg, ack) => {
      if (typeof ack !== 'function') return;
      try { ack(staleInstances ? { ok: true, gone: await staleInstances(id, msg?.held) } : { ok: false }); } catch (e) { log.warn?.({ satelliteId: id, err: e.message }, 'Réconciliation impossible'); ack({ ok: false }); }
    });

    // Accès base de données par procuration (le satellite n'a pas de MongoDB) : cf. db-gateway.js.
    socket.on('db', async (msg, ack) => {
      if (typeof ack !== 'function') return;
      ack(dbGateway ? await dbGateway.handle(id, msg) : { ok: false, code: 'UNAVAILABLE' });
    });

    // Services du cœur par procuration (`ctx.instancesIndex`, `ctx.mcp`) : cf. service-gateway.js.
    socket.on('svc', async (msg, ack) => {
      if (typeof ack !== 'function') return;
      ack(serviceGateway ? await serviceGateway.handle(id, msg) : { ok: false, code: 'UNAVAILABLE' });
    });

    // Temps réel satellite → utilisateur (`ctx.realtime.emitToUser`) : module hébergé, événement déclaré, utilisateur récemment servi par CE satellite.
    socket.on('rt', async (m) => {
      try {
        if (!m || typeof m.moduleId !== 'string' || typeof m.userId !== 'string' || typeof m.type !== 'string') return;
        const manifest = registry?.get(m.moduleId)?.manifest;
        if (!manifest?.events?.includes(m.type) || !(manifest.permissions ?? []).includes('realtime:user')) return;
        if (!((served.get(id)?.get(m.userId) ?? 0) > clock() - USER_WINDOW_MS)) return;
        if (!(await dbGateway?.hostedModules(id))?.has(m.moduleId)) return;
        const payload = m.payload && typeof m.payload === 'object' ? m.payload : {};
        if (JSON.stringify(payload).length > MAX_RT_BYTES) return;
        userIo?.to(`user:${m.userId}`).emit('user-event', { type: m.type, moduleId: m.moduleId, ts: Date.now(), payload });
      } catch { /* jamais bloquant */ }
    });

    socket.on('disconnect', () => {
      if (sockets.get(id) !== socket) return; // remplacé par une session plus récente
      sockets.delete(id);
      storage.detach(id);
      service.touch(id, { status: 'offline' }).catch(() => {});
      bus.emit({ type: 'core.satellite.offline', severity: 'warning', payload: { satelliteId: id, name } });
      log.info?.({ satelliteId: id }, 'Satellite déconnecté');
    });
  });

  const ask = async (satelliteId, event, msg) => {
    const fail = (code) => { throw Object.assign(new Error(code), { code }); };
    const socket = sockets.get(String(satelliteId)); if (!socket) return fail('SATELLITE_OFFLINE');
    const res = await socket.timeout(20_000).emitWithAck(event, msg).catch(() => fail('SATELLITE_TIMEOUT'));
    if (!res?.ok) fail(/^[A-Z_]{2,40}$/.test(res?.code ?? '') ? res.code : 'FAILED');
  };

  return {
    isOnline: (id) => sockets.has(String(id)),
    /** Pilotes de fichiers exécutés sur le satellite (voir storage-link.js). */
    storage,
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
    /** Demande de mise à jour au satellite : il choisit lui-même sa source (dépôt de son environnement) et vérifie l'archive (SHA-256). */
    async selfUpdate(satelliteId, tag) {
      const socket = sockets.get(String(satelliteId));
      if (!socket) throw Object.assign(new Error('SATELLITE_OFFLINE'), { code: 'SATELLITE_OFFLINE' });
      const res = await socket.timeout(45_000).emitWithAck('selfUpdate', { tag }).catch(() => { throw Object.assign(new Error('SATELLITE_TIMEOUT'), { code: 'SATELLITE_TIMEOUT' }); });
      if (!res?.ok) throw Object.assign(new Error(String(res?.code ?? 'UPDATE_FAILED')), { code: String(res?.code ?? 'UPDATE_FAILED').slice(0, 40) });
      return res.result ?? {};
    },
    /** Demande au satellite d'installer / retirer des modules : il télécharge depuis ses propres dépôts et vérifie chaque hash. */
    async modulesSync(satelliteId, msg) {
      const fail = (code) => { throw Object.assign(new Error(code), { code }); };
      const socket = sockets.get(String(satelliteId));
      if (!socket) fail('SATELLITE_OFFLINE');
      const res = await socket.timeout(45_000).emitWithAck('modulesSync', msg).catch(() => fail('SATELLITE_TIMEOUT')); // satellite plus ancien : jamais d'accusé
      if (!res?.ok) fail(/^[A-Z_]{2,40}$/.test(res?.code ?? '') ? res.code : 'SYNC_FAILED');
    },
    /** Relaie une requête HTTP de module (déjà authentifiée et autorisée par le maître) vers le satellite qui porte l'instance. */
    async httpRelay(satelliteId, msg, { timeoutMs = 60_000 } = {}) {
      const socket = sockets.get(String(satelliteId));
      if (!socket) throw new Error('SATELLITE_OFFLINE');
      const res = await socket.timeout(timeoutMs).emitWithAck('httpRelay', { ...msg, instance: enc(msg.instance) }).catch(() => { throw new Error('SATELLITE_TIMEOUT'); });
      if (!res?.ok || !Number.isInteger(res.status) || typeof res.body !== 'string') throw new Error('SATELLITE_ERROR');
      if (res.chunked !== undefined) {
        const c = res.chunked;
        if (!c || typeof c.id !== 'string' || !Number.isInteger(c.chunks) || c.chunks < 1 || c.chunks > 64) throw new Error('SATELLITE_ERROR');
        // Grosse réponse : le maître tire les morceaux un à un (mémoire bornée) ; le satellite libère l'entrée à la fin ou après 2 min.
        const pull = (index, release) => socket.timeout(timeoutMs).emitWithAck('httpChunk', { id: c.id, index, release }).catch(() => { throw new Error('SATELLITE_TIMEOUT'); });
        return { ...res, stream: (async function* () {
          try {
            for (let i = 0; i < c.chunks; i++) {
              const r = await pull(i);
              if (!r?.ok || typeof r.data !== 'string') throw new Error('SATELLITE_ERROR');
              yield Buffer.from(r.data, 'base64');
            }
          } finally { await pull(0, true).catch(() => {}); }
        })() };
      }
      return res;
    },
    /** Note qu'un utilisateur est servi par ce satellite (autorise ensuite les émissions temps réel vers lui). */
    noteUser(satelliteId, userId) {
      const k = String(satelliteId);
      if (!served.has(k)) served.set(k, new Map());
      const m = served.get(k); m.set(String(userId), clock());
      if (m.size > 5000) for (const [u, t] of m) if (t < clock() - USER_WINDOW_MS) m.delete(u);
    },
    /** Ce satellite a-t-il servi cet utilisateur récemment ? (borne l'accès aux données « par utilisateur » et le temps réel) */
    serves: (satelliteId, userId) => (served.get(String(satelliteId))?.get(String(userId)) ?? 0) > clock() - USER_WINDOW_MS,
    /** Message Socket.io `module-message` d'un utilisateur, exécuté sur le satellite (rôle et accès au module déjà contrôlés par le maître). */
    async clientMessage(satelliteId, msg) {
      const socket = sockets.get(String(satelliteId));
      if (!socket) throw Object.assign(new Error('satellite_offline'), { code: 'satellite_offline' });
      const res = await socket.timeout(30_000).emitWithAck('clientMessage', msg).catch(() => { throw Object.assign(new Error('satellite_timeout'), { code: 'satellite_timeout' }); });
      if (!res?.ok) throw Object.assign(new Error(String(res?.error ?? 'failed').slice(0, 200)), { code: res?.code ?? 'failed' });
      return res.result === undefined ? {} : dec(res.result);
    },
    /** Le socket navigateur d'un utilisateur s'est fermé : le satellite libère ses flux et sessions. */
    socketGone(satelliteId, msg) { sockets.get(String(satelliteId))?.emit('socketGone', msg); },
    /** Libère les ressources d'une instance côté satellite (désactivation, suppression, déplacement). */
    async instanceGone(satelliteId, { moduleId, instanceId, kind }) {
      const socket = sockets.get(String(satelliteId));
      if (!socket) return false;
      const res = await socket.timeout(5000).emitWithAck('instanceGone', { moduleId, instanceId, kind }).catch(() => null);
      return Boolean(res?.ok);
    },
    /** Liste des maîtres (adresses + empreintes) : chaque satellite saura où se reconnecter. */
    broadcastMasters: (list) => { for (const s of sockets.values()) s.emit('masters', list); },
    /** Secrets partagés d'un maître secondaire : uniquement sur son canal TLS épinglé, après désignation par un administrateur. */
    async standbyConfig(satelliteId, msg) { return ask(satelliteId, 'standbyConfig', msg); },
    async standbyRevoke(satelliteId) { return ask(satelliteId, 'standbyRevoke', {}); },
    onlineIds: () => [...sockets.keys()],
    /** Coupe immédiatement la session d'un satellite (révocation, suppression). */
    disconnect(id) { const s = sockets.get(String(id)); if (s) { sockets.delete(String(id)); s.disconnect(true); } },
    offlineAfterMs: OFFLINE_AFTER_MS,
    close: () => { for (const s of sockets.values()) s.disconnect(true); sockets.clear(); },
  };
}
