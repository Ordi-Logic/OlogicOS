import { Server } from 'socket.io';
import { canAccessModule, restrictedSet } from '../auth/access.js';
import { canSee } from '../auth/ownership.js';

const roomModule = (m) => `module:${m}`;
const roomInstance = (m, i) => `module:${m}:instance:${i}`;
const NOTIFY = new Set(['warning', 'error', 'critical']);
// Écran verrouillé : les événements du bus ne sont plus diffusés à ces sockets (ils restent connectés : terminaux préservés).
const LOCKED_ROOM = 'locked:screen';

/**
 * Passerelle Socket.io authentifiée (JWT au handshake : `io(url, { auth: { token } })`).
 * Salles : module:<id>, module:<id>:instance:<id>, notifications (sévérité ≥ warning).
 * Le socket est coupé à l'expiration du JWT (le client se reconnecte avec un jeton rafraîchi).
 */
export function attachGateway({ app, bus, registry, repos, config, clientMessages = null }) {
  const io = new Server(app.server, {
    path: '/socket.io',
    maxHttpBufferSize: 10 * 1024 * 1024, // réponses de routes relayées par un satellite (≤ 6 Mo + base64) ; les sockets sont authentifiés
    cors: config.corsOrigins?.length ? { origin: config.corsOrigins, credentials: true } : undefined,
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string') throw new Error('no token');
      const claims = app.jwt.verify(token);
      const user = await repos.users.findById(claims.sub);
      if (claims.scope || !user || user.isActive === false || user.serviceOnly === true || user.tokenVersion !== claims.tv) throw new Error('revoked');
      const allowedModules = (await app.groupResolver?.allowedModules(user)) ?? user.allowedModules ?? '*';
      socket.data.user = { id: String(user._id), role: user.role, email: user.email, allowedModules };
      socket.data.exp = claims.exp;
      socket.data.sid = typeof claims.sid === 'string' ? claims.sid : null;
      socket.data.lock = (await app.sessionLocks?.modeOf(socket.data.sid)) ?? null;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.data.user.id}`);
    if (socket.data.sid) socket.join(`sid:${socket.data.sid}`);
    if (socket.data.lock === 'screen') socket.join(LOCKED_ROOM);
    if (socket.data.user.role === 'admin') { socket.join('system:updater'); socket.join('role:admin'); } // progression des mises à jour ; événements d'instances privées
    // Notifications : l'utilisateur restreint (allowedModules) ne reçoit que celles de ses modules + celles du cœur.
    const restricted = restrictedSet(socket.data.user);
    if (restricted) { socket.join('notifications:core'); for (const m of restricted) socket.join(`notifications:${m}`); } else socket.join('notifications');

    const remaining = socket.data.exp * 1000 - Date.now();
    const expiry = setTimeout(() => { socket.emit('auth:expired'); socket.disconnect(true); }, Math.max(remaining, 0));
    expiry.unref?.();
    socket.on('disconnect', () => {
      clearTimeout(expiry);
      for (const d of clientMessages?.disconnect ?? []) { try { d.fn({ user: socket.data.user, socketId: socket.id }); } catch { /* module défaillant */ } }
    });

    // module-message { moduleId, type, payload } → ack. Seuls les handlers enregistrés par un module (permission realtime:session).
    socket.on('module-message', async (msg, ack = () => {}) => {
      try {
        if (socket.data.user.role === 'viewer') return ack({ ok: false, error: 'forbidden' }); // lecture seule
        if (socket.data.lock) return ack({ ok: false, error: 'locked' });
        if (!canAccessModule(socket.data.user, msg?.moduleId)) return ack({ ok: false, error: 'forbidden' });
        const h = clientMessages?.handlers.get(`${msg?.moduleId}\u0000${msg?.type}`);
        if (!h) return ack({ ok: false, error: 'unknown_message' });
        ack({ ok: true, ...(await h({ user: socket.data.user, socketId: socket.id }, msg.payload ?? {})) });
      } catch (e) {
        ack({ ok: false, error: typeof e?.code === 'string' ? e.code : 'failed' });
      }
    });

    // subscribe { moduleId, instanceId? } → ack { ok, room? , error? }
    socket.on('subscribe', async (msg, ack = () => {}) => {
      try {
        const { moduleId, instanceId } = msg ?? {};
        if (typeof moduleId !== 'string' || !registry.has(moduleId)) return ack({ ok: false, error: 'unknown_module' });
        if (!canAccessModule(socket.data.user, moduleId)) return ack({ ok: false, error: 'forbidden' });
        if (instanceId === undefined) {
          await socket.join(roomModule(moduleId));
          return ack({ ok: true, room: roomModule(moduleId) });
        }
        const inst = await repos.instances.findById(String(instanceId)).catch(() => null);
        if (!inst || inst.moduleId !== moduleId) return ack({ ok: false, error: 'unknown_instance' });
        if (!canSee({ _id: socket.data.user.id, role: socket.data.user.role }, inst)) return ack({ ok: false, error: 'unknown_instance' });
        await socket.join(roomInstance(moduleId, String(inst._id)));
        return ack({ ok: true, room: roomInstance(moduleId, String(inst._id)) });
      } catch {
        return ack({ ok: false, error: 'bad_request' });
      }
    });

    socket.on('unsubscribe', async (msg, ack = () => {}) => {
      const { moduleId, instanceId } = msg ?? {};
      if (typeof moduleId !== 'string') return ack({ ok: false });
      await socket.leave(instanceId ? roomInstance(moduleId, String(instanceId)) : roomModule(moduleId));
      ack({ ok: true });
    });
  });

  // Verrou posé ou levé sur une session : mise à jour de ses sockets (tous les onglets) et notification au client.
  const offLocks = app.sessionLocks?.onChange((sid, mode) => {
    for (const s of io.of('/').sockets.values()) {
      if (s.data.sid !== sid) continue;
      s.data.lock = mode;
      if (mode === 'screen') s.join(LOCKED_ROOM); else s.leave(LOCKED_ROOM);
      s.emit('session:lock', { mode });
    }
  });

  // Regroupement : les événements `info` non persistés d'un module partent en `metrics.batch` toutes les `batchMs` (0 = désactivé).
  // Les `warning`+ et `persist` restent immédiats (alertes jamais retardées). Seules les salles module / instance les reçoivent.
  const batchMs = Number.isFinite(config.metricsBatchMs) ? config.metricsBatchMs : 500;
  const pending = new Map(); // moduleId → { items: [] }
  let batchTimer = null;
  const flushBatches = () => {
    batchTimer = null;
    for (const [moduleId, { items }] of pending) {
      io.to(roomModule(moduleId)).except(LOCKED_ROOM).emit('metrics.batch', { ts: Date.now(), items });
      // Abonnés à une seule instance (pas à la salle module) : uniquement les items de leur instance.
      const byInstance = new Map();
      for (const it of items) if (it.instanceId) (byInstance.get(it.instanceId) ?? byInstance.set(it.instanceId, []).get(it.instanceId)).push(it);
      for (const [iid, list] of byInstance) io.to(roomInstance(moduleId, iid)).except([roomModule(moduleId), LOCKED_ROOM]).emit('metrics.batch', { ts: Date.now(), items: list });
    }
    pending.clear();
  };
  const enqueue = (moduleId, out) => {
    const q = pending.get(moduleId) ?? pending.set(moduleId, { items: [] }).get(moduleId);
    q.items.push(out);
    if (!batchTimer) { batchTimer = setTimeout(flushBatches, batchMs); batchTimer.unref?.(); }
  };

  // Instances privées : leurs événements ne partent que vers leur propriétaire et les admins (jamais vers les salles de module / notifications).
  // Cache court (id → ownerId | null si non privée) pour ne pas lire la base à chaque événement.
  const privacy = new Map();
  const PRIVACY_TTL_MS = 10_000;
  const privacyOf = async (instanceId) => {
    const hit = privacy.get(instanceId);
    if (hit && hit.exp > Date.now()) return hit.owner;
    const inst = await repos.instances.findById(String(instanceId)).catch(() => null);
    const owner = inst?.visibility === 'private' ? String(inst.ownerId ?? '') : null;
    privacy.set(instanceId, { owner, exp: Date.now() + PRIVACY_TTL_MS });
    if (privacy.size > 5000) privacy.clear();
    return owner;
  };

  const dispatch = (ev) => {
    const out = { id: ev.id, type: ev.type, ts: ev.ts, severity: ev.severity, moduleId: ev.moduleId, instanceId: ev.instanceId, payload: ev.payload };
    if (batchMs > 0 && ev.moduleId && ev.severity === 'info' && !ev.persist) return enqueue(ev.moduleId, out);
    let target = io;
    const rooms = [];
    if (ev.moduleId) rooms.push(roomModule(ev.moduleId));
    if (ev.moduleId && ev.instanceId) rooms.push(roomInstance(ev.moduleId, ev.instanceId));
    if (NOTIFY.has(ev.severity)) rooms.push('notifications', ev.moduleId ? `notifications:${ev.moduleId}` : 'notifications:core');
    if (!rooms.length) return;
    for (const r of rooms) target = target.to(r);
    target.except(LOCKED_ROOM).emit('event', out); // Socket.io dédoublonne un socket présent dans plusieurs salles
  };
  const off = bus.onAny((ev) => {
    if (!ev.instanceId) return dispatch(ev);
    const hit = privacy.get(ev.instanceId);
    const route = (owner) => {
      if (owner === null) return dispatch(ev);
      const out = { id: ev.id, type: ev.type, ts: ev.ts, severity: ev.severity, moduleId: ev.moduleId, instanceId: ev.instanceId, payload: ev.payload };
      const rooms = [`user:${owner}`, 'role:admin'];
      if (ev.moduleId) rooms.push(roomInstance(ev.moduleId, ev.instanceId));
      let t = io; for (const r of rooms) t = t.to(r);
      t.except(LOCKED_ROOM).emit('event', out);
    };
    if (hit && hit.exp > Date.now()) return route(hit.owner);
    privacyOf(ev.instanceId).then(route).catch(() => {}); // erreur de lecture : on n'émet rien plutôt que de risquer une fuite
  });

  /** Droits, groupes ou état d'un compte modifiés : ses sockets sont coupées ; le client renouvelle son jeton puis se reconnecte. */
  const disconnectUser = (userId) => {
    for (const s of io.of('/').sockets.values()) {
      if (s.data.user?.id !== String(userId)) continue;
      s.emit('auth:expired');
      s.disconnect(true);
    }
  };

  /** Visibilité ou propriétaire d'une instance modifiés : oublie le cache et retire de sa salle les abonnés qui ne la voient plus. */
  const revalidateInstance = async (instanceId) => {
    const iid = String(instanceId);
    privacy.delete(iid);
    const inst = await repos.instances?.findById(iid);
    if (!inst) return;
    const room = roomInstance(inst.moduleId, iid);
    for (const s of io.of('/').sockets.values()) {
      if (s.rooms.has(room) && !canSee({ _id: s.data.user.id, role: s.data.user.role }, inst)) s.leave(room);
    }
  };

  return { io, disconnectUser, revalidateInstance, close: async () => { off(); offLocks?.(); clearTimeout(batchTimer); flushBatches(); await io.close(); } };
}
