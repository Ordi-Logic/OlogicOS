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
    cors: config.corsOrigins?.length ? { origin: config.corsOrigins, credentials: true } : undefined,
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string') throw new Error('no token');
      const claims = app.jwt.verify(token);
      const user = await repos.users.findById(claims.sub);
      if (!user || user.isActive === false || user.tokenVersion !== claims.tv) throw new Error('revoked');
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

  const off = bus.onAny((ev) => {
    const out = { id: ev.id, type: ev.type, ts: ev.ts, severity: ev.severity, moduleId: ev.moduleId, instanceId: ev.instanceId, payload: ev.payload };
    let target = io;
    const rooms = [];
    if (ev.moduleId) rooms.push(roomModule(ev.moduleId));
    if (ev.moduleId && ev.instanceId) rooms.push(roomInstance(ev.moduleId, ev.instanceId));
    if (NOTIFY.has(ev.severity)) rooms.push('notifications', ev.moduleId ? `notifications:${ev.moduleId}` : 'notifications:core');
    if (!rooms.length) return;
    for (const r of rooms) target = target.to(r);
    target.emit('event', out); // Socket.io dédoublonne un socket présent dans plusieurs salles
  });

  return { io, close: async () => { off(); await io.close(); } };
}
