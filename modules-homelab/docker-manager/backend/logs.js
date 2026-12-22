// Flux de logs en direct, PRIVÉ par session : client → serveur `docker-manager.logs-subscribe`, serveur → utilisateur `docker-manager.log-line`
// (ctx.realtime.emitToUser, jamais le bus). Aucune ligne de log n'est écrite dans les journaux serveur.
import { DmError, containerRef, clampTail } from './validate.js';
import { clientOf, parseLine } from './actions.js';

const MAX_PER_SOCKET = 3;
const MAX_LIFETIME_MS = 60 * 60_000;
const MAX_LINE = 4000;
const ROLES = new Set(['admin', 'operator']);

export function registerLogStreams(ctx) {
  const sessions = new Map(); // socketId → Map(key → { close, timer })
  const closeOne = (socketId, key) => {
    const m = sessions.get(socketId); const s = m?.get(key);
    if (!s) return;
    clearTimeout(s.timer); m.delete(key); if (!m.size) sessions.delete(socketId);
    s.close();
  };
  const closeAll = (socketId) => { for (const key of [...(sessions.get(socketId)?.keys() ?? [])]) closeOne(socketId, key); };

  ctx.realtime.onClientMessage('docker-manager.logs-subscribe', async ({ user, socketId }, payload = {}) => {
    if (!ROLES.has(user?.role)) throw new DmError('FORBIDDEN');
    const { instanceId, containerId } = payload;
    if (typeof instanceId !== 'string') throw new DmError('invalid_input');
    containerRef(containerId);
    const inst = await ctx.getInstance(instanceId); // 404 si étranger
    const key = `${instanceId}:${containerId}`;
    closeOne(socketId, key); // ré-abonnement = remplacement
    if ((sessions.get(socketId)?.size ?? 0) >= MAX_PER_SOCKET) throw new DmError('too_many_streams');
    const streamId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const emit = (extra) => ctx.realtime.emitToUser(user.id, 'docker-manager.log-line', { instanceId, containerId, streamId, ...extra });
    let handle; let ended = false;
    try {
      handle = await clientOf(ctx, inst.config).followLogs(containerId, {
        tail: clampTail(payload.tail, 100, 1000), timestamps: true,
        onLines: (batch) => emit({ lines: batch.map((l) => parseLine(l, true, MAX_LINE)) }),
        onEnd: (reason) => { ended = true; emit({ ended: true, reason }); const m = sessions.get(socketId); const s = m?.get(key); if (s?.streamId === streamId) { clearTimeout(s.timer); m.delete(key); if (!m.size) sessions.delete(socketId); } },
      });
    } catch (e) { throw new DmError(e.code ?? 'error'); }
    if (ended) return { streamId, ended: true };
    const timer = setTimeout(() => closeOne(socketId, key), MAX_LIFETIME_MS);
    timer.unref?.();
    if (!sessions.has(socketId)) sessions.set(socketId, new Map());
    sessions.get(socketId).set(key, { close: handle.close, timer, streamId });
    return { streamId };
  });

  ctx.realtime.onClientMessage('docker-manager.logs-unsubscribe', async ({ socketId }, payload = {}) => {
    if (typeof payload.instanceId === 'string' && typeof payload.containerId === 'string') closeOne(socketId, `${payload.instanceId}:${payload.containerId}`);
    else closeAll(socketId);
    return {};
  });
  ctx.realtime.onSocketDisconnect(({ socketId }) => closeAll(socketId));
  return { count: () => [...sessions.values()].reduce((a, m) => a + m.size, 0) };
}
