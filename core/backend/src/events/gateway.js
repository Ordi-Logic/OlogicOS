import { Server } from 'socket.io';
import { canAccessModule, restrictedSet } from '../auth/access.js';

const roomModule = (m) => `module:${m}`;
const roomInstance = (m, i) => `module:${m}:instance:${i}`;
const NOTIFY = new Set(['warning', 'error', 'critical']);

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
      if (claims.scope || !user || user.isActive === false || user.tokenVersion !== claims.tv) throw new Error('revoked');
      socket.data.user = { id: String(user._id), role: user.role, email: user.email, allowedModules: user.allowedModules ?? '*' };
      socket.data.exp = claims.exp;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.data.user.id}`);
    if (socket.data.user.role === 'admin') socket.join('system:updater'); // progression des mises à jour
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

  // Regroupement : les événements `info` non persistés d'un module partent en `metrics.batch` toutes les `batchMs` (0 = désactivé).
  // Les `warning`+ et `persist` restent immédiats (alertes jamais retardées). Seules les salles module / instance les reçoivent.
  const batchMs = Number.isFinite(config.metricsBatchMs) ? config.metricsBatchMs : 500;
  const pending = new Map(); // moduleId → { items: [] }
  let batchTimer = null;
  const flushBatches = () => {
    batchTimer = null;
    for (const [moduleId, { items }] of pending) {
      io.to(roomModule(moduleId)).emit('metrics.batch', { ts: Date.now(), items });
      // Abonnés à une seule instance (pas à la salle module) : uniquement les items de leur instance.
      const byInstance = new Map();
      for (const it of items) if (it.instanceId) (byInstance.get(it.instanceId) ?? byInstance.set(it.instanceId, []).get(it.instanceId)).push(it);
      for (const [iid, list] of byInstance) io.to(roomInstance(moduleId, iid)).except(roomModule(moduleId)).emit('metrics.batch', { ts: Date.now(), items: list });
    }
    pending.clear();
  };
  const enqueue = (moduleId, out) => {
    const q = pending.get(moduleId) ?? pending.set(moduleId, { items: [] }).get(moduleId);
    q.items.push(out);
    if (!batchTimer) { batchTimer = setTimeout(flushBatches, batchMs); batchTimer.unref?.(); }
  };

  const off = bus.onAny((ev) => {
    const out = { id: ev.id, type: ev.type, ts: ev.ts, severity: ev.severity, moduleId: ev.moduleId, instanceId: ev.instanceId, payload: ev.payload };
    if (batchMs > 0 && ev.moduleId && ev.severity === 'info' && !ev.persist) return enqueue(ev.moduleId, out);
    let target = io;
    const rooms = [];
    if (ev.moduleId) rooms.push(roomModule(ev.moduleId));
    if (ev.moduleId && ev.instanceId) rooms.push(roomInstance(ev.moduleId, ev.instanceId));
    if (NOTIFY.has(ev.severity)) rooms.push('notifications', ev.moduleId ? `notifications:${ev.moduleId}` : 'notifications:core');
    if (!rooms.length) return;
    for (const r of rooms) target = target.to(r);
    target.emit('event', out); // Socket.io dédoublonne un socket présent dans plusieurs salles
  });

  return { io, close: async () => { off(); clearTimeout(batchTimer); await io.close(); } };
}
