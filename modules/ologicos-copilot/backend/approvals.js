import { randomUUID } from 'node:crypto';
import { insertApproval, updateApproval } from './store.js';

const DEFAULT_TTL_MS = 10 * 60_000;

/**
 * Pause / reprise des appels d'outils modificateurs : la boucle de l'agent `await` request() ; l'utilisateur
 * résout via decide() (routes approve/reject). Les arguments exécutés sont ceux conservés ICI (mémoire),
 * jamais ceux renvoyés par le client. Expiration automatique ⇒ refus.
 */
export function createApprovals(ctx, { ttlMs = Number(process.env.OLOGICOS_COPILOT_APPROVAL_TTL_MS) || DEFAULT_TTL_MS } = {}) {
  const pending = new Map(); // approvalId → { resolve, timer, userId, runId, emit }

  function settle(id, decision, by) {
    const p = pending.get(id);
    if (!p) return false;
    pending.delete(id);
    clearTimeout(p.timer);
    p.emit('approval-resolved', { approvalId: id, decision });
    updateApproval(ctx, id, { status: decision, decidedBy: by ?? null, decidedAt: new Date() }).catch(() => {});
    p.resolve({ decision, by: by ?? null, at: new Date().toISOString() });
    return true;
  }

  return {
    /** → Promise<{ decision: 'approved'|'rejected'|'expired'|'cancelled', by, at }> */
    request({ runId, conversationId, userId, callId, name, moduleId, destructive, args, argsMasked, instanceId, instanceName, emit }) {
      const id = randomUUID();
      const expiresAt = new Date(Date.now() + ttlMs);
      insertApproval(ctx, { _id: id, runId, conversationId, userId, callId, toolName: name, moduleId, destructive, instanceId: instanceId ?? null, args: argsMasked, status: 'pending', createdAt: new Date(), expiresAt }).catch(() => {});
      return new Promise((resolve) => {
        const timer = setTimeout(() => settle(id, 'expired', null), ttlMs);
        timer.unref?.();
        pending.set(id, { resolve, timer, userId, runId, emit });
        emit('approval-required', { approvalId: id, callId, name, moduleId, destructive, args: argsMasked, instanceId: instanceId ?? null, instanceName: instanceName ?? null, expiresAt: expiresAt.toISOString() });
      });
    },
    /** Retourne false si l'approbation est inconnue, déjà résolue ou n'appartient pas à l'utilisateur (sauf admin). */
    decide(id, decision, user) {
      const p = pending.get(id);
      if (!p) return false;
      if (p.userId !== user.id && user.role !== 'admin') return false;
      return settle(id, decision, user.id);
    },
    ownerOf: (id) => pending.get(id)?.userId ?? null,
    cancelRun(runId) { for (const [id, p] of [...pending]) if (p.runId === runId) settle(id, 'cancelled', null); },
    pendingCount: () => pending.size,
  };
}
