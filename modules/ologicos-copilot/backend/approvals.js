import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { insertApproval, updateApproval } from './store.js';

const DEFAULT_TTL_MS = 10 * 60_000;
const SECRET_TTL_MS = 15 * 60_000; // réutilisation d'un secret saisi : même conversation, même utilisateur, même cible
const GRANT_TTL_MS = 8 * 3600_000; // « autoriser pour la session »
const NOTIFY_DELAY_MS = 15_000; // laisse le temps de répondre devant l'écran avant de solliciter le téléphone
const sha256 = (s) => createHash('sha256').update(String(s)).digest();

/**
 * Pause / reprise des appels d'outils modificateurs : la boucle de l'agent `await` request() ; l'utilisateur
 * résout via decide() (routes approve/reject). Les arguments exécutés sont ceux conservés ICI (mémoire),
 * jamais ceux renvoyés par le client. Expiration automatique ⇒ refus.
 */
export function createApprovals(ctx, { ttlMs = Number(process.env.OLOGICOS_COPILOT_APPROVAL_TTL_MS) || DEFAULT_TTL_MS, notifyDelayMs = Number(process.env.OLOGICOS_COPILOT_NOTIFY_DELAY_MS) || NOTIFY_DELAY_MS } = {}) {
  const pending = new Map(); // approvalId → { resolve, timer, userId, conversationId, name, instanceId, runId, emit, fields, key, event }
  // Autorisations de session : (propriétaire, conversation, outil) → { instances: Set | '*', exp }. Mémoire uniquement.
  const grants = new Map();
  const grantKey = (userId, conversationId, name) => JSON.stringify([userId, conversationId, name]);
  const grantOf = (key) => {
    const g = grants.get(key);
    if (g && g.exp < Date.now()) { grants.delete(key); return null; }
    return g ?? null;
  };
  function addGrant(p, scope) {
    const key = grantKey(p.userId, p.conversationId, p.name);
    const prev = grantOf(key)?.instances;
    // Sans instance (outil du cœur, `noInstance`), la seule portée possible est l'outil lui-même.
    const targets = p.instanceIds?.length ? p.instanceIds : p.instanceId ? [p.instanceId] : [];
    const all = scope === 'all' || !targets.length || prev === '*';
    grants.set(key, { instances: all ? '*' : new Set([...(prev ?? []), ...targets]), exp: Date.now() + GRANT_TTL_MS });
  }
  const remembered = new Map(); // clé (utilisateur, conversation, outil, cible) → { values, exp } ; mémoire uniquement
  const recall = (key) => {
    const now = Date.now();
    for (const [k, v] of remembered) if (v.exp < now) remembered.delete(k);
    return key ? remembered.get(key)?.values ?? null : null;
  };

  /** Sans secret à saisir ni effet destructif : seul cas où une notification peut approuver (le refus est toujours permis). */
  const approvableFromNotice = (p) => !p.destructive && !p.fields.length;
  const accountOf = async (p) => {
    const u = await ctx.users?.resolve(p.userId);
    if (!u || !u.isActive || u.serviceOnly || !['admin', 'operator'].includes(u.role)) return null;
    const allowed = (m) => !m || u.allowedModules === '*' || u.allowedModules.includes(m);
    return allowed(ctx.moduleId) && allowed(p.moduleId) ? u : null;
  };

  async function notify(id, notice) {
    const p = pending.get(id);
    if (!p) return;
    const user = await accountOf(p);
    if (!user || pending.get(id) !== p) return;
    // Jeton à usage unique propre à cette demande : seule son empreinte reste ici, il meurt avec la demande.
    const token = randomBytes(32).toString('base64url');
    Object.assign(p, { tokenHash: sha256(token), tokenVersion: user.tokenVersion });
    await ctx.notifications.notifyUser(p.userId, { ref: id, expiresAt: p.event.expiresAt, ...notice, actions: approvableFromNotice(p) ? ['approve', 'reject'] : ['reject'], token });
  }

  function settle(id, decision, by, secrets = null, via = null) {
    const p = pending.get(id);
    if (!p) return false;
    pending.delete(id);
    clearTimeout(p.timer);
    clearTimeout(p.notifyTimer);
    p.emit('approval-resolved', { approvalId: id, decision });
    updateApproval(ctx, id, { status: decision, decidedBy: by ?? null, decidedAt: new Date(), ...(via ? { decidedVia: via } : {}) }).catch(() => {});
    p.resolve({ decision, by: by ?? null, at: new Date().toISOString(), ...(secrets ? { secrets } : {}) });
    return true;
  }

  return {
    /** → Promise<{ decision: 'approved'|'rejected'|'expired'|'cancelled', by, at }> */
    request({ runId, conversationId, userId, callId, name, moduleId, destructive, args, argsMasked, instanceId, instanceIds = null, instanceName, instanceNames = {}, secretSpec = null, notice = null, emit, ttlMs: requestTtlMs = ttlMs }) {
      const id = randomUUID();
      const fields = secretSpec?.fields ?? [];
      const key = fields.length ? JSON.stringify([userId, conversationId, name, secretSpec.bind.map((k) => args?.[k] ?? null)]) : null;
      const expiresAt = new Date(Date.now() + requestTtlMs);
      insertApproval(ctx, { _id: id, runId, conversationId, userId, callId, toolName: name, moduleId, destructive, instanceId: instanceId ?? null, args: argsMasked, status: 'pending', createdAt: new Date(), expiresAt }).catch(() => {});
      return new Promise((resolve) => {
        const timer = setTimeout(() => settle(id, 'expired', null), requestTtlMs);
        timer.unref?.();
        const event = { approvalId: id, callId, name, moduleId, destructive, args: argsMasked, instanceId: instanceId ?? null, instanceName: instanceName ?? null, instanceNames, expiresAt: expiresAt.toISOString(), grantable: !fields.length, ...(fields.length ? { secretFields: fields } : {}) };
        const entry = { resolve, timer, userId, conversationId, name, moduleId, destructive, instanceId: instanceId ?? null, instanceIds, runId, emit, fields, key, event };
        pending.set(id, entry);
        if (notice && ctx.notifications?.notifyUser) {
          entry.notifyTimer = setTimeout(() => notify(id, notice).catch((e) => ctx.logger?.warn?.({ code: e?.code ?? 'FAILED' }, 'Approbation non notifiée')), notifyDelayMs);
          entry.notifyTimer.unref?.();
        }
        emit('approval-required', { ...event, ...(fields.length ? { secretsCached: !!recall(key) } : {}) });
      });
    },
    /**
     * Retourne false si l'approbation est inconnue, déjà résolue ou n'appartient pas à l'utilisateur (sauf admin),
     * 'secrets_required' si un secret attendu manque (l'approbation reste en attente).
     */
    decide(id, decision, user, input = null, grant = null) {
      const p = pending.get(id);
      if (!p) return false;
      if (p.userId !== user.id && user.role !== 'admin') return false;
      if (decision !== 'approved' || !p.fields.length) {
        // Seul le propriétaire de la conversation ouvre une autorisation de session ; la cible vient de la demande, jamais du client.
        if (decision === 'approved' && (grant === 'instance' || grant === 'all') && p.userId === user.id) addGrant(p, grant);
        return settle(id, decision, user.id);
      }
      const cached = recall(p.key);
      const values = {};
      for (const f of p.fields) {
        const v = typeof input?.[f] === 'string' && input[f] ? input[f] : cached?.[f];
        if (!v || v.length > 4096) return 'secrets_required';
        values[f] = v;
      }
      remembered.set(p.key, { values, exp: Date.now() + SECRET_TTL_MS });
      return settle(id, decision, user.id, values);
    },
    /**
     * Décision prise depuis une notification (jeton à usage unique, sans session) : le compte est revérifié et une
     * approbation destructive ou à secret est refusée. `false` = réponse uniforme, sans dire pourquoi.
     */
    async decideByToken(id, token, decision) {
      const p = pending.get(id);
      if (!p?.tokenHash || !timingSafeEqual(p.tokenHash, sha256(token))) return false;
      if (decision !== 'rejected' && !(decision === 'approved' && approvableFromNotice(p))) return false;
      const user = await accountOf(p);
      if (!user || user.tokenVersion !== p.tokenVersion || pending.get(id) !== p) return false;
      return settle(id, decision, p.userId, null, 'notification');
    },
    ownerOf: (id) => pending.get(id)?.userId ?? null,
    /** `{ userId, conversationId }` d'une demande en attente, ou null. */
    lookup(id) {
      const p = pending.get(id);
      return p ? { userId: p.userId, conversationId: p.conversationId } : null;
    },
    /** Demandes en attente d'une conversation, au format de l'événement `approval-required` (réhydratation de l'UI). */
    pendingFor: (conversationId) => [...pending.values()].filter((p) => p.conversationId === conversationId)
      .map((p) => ({ ...p.event, ...(p.fields.length ? { secretsCached: !!recall(p.key) } : {}) })),
    isGranted(userId, conversationId, name, instanceId) {
      const g = grantOf(grantKey(userId, conversationId, name));
      if (!g) return false;
      if (g.instances === '*') return true;
      const wanted = Array.isArray(instanceId) ? instanceId : instanceId ? [instanceId] : [];
      return wanted.length > 0 && wanted.every((id) => g.instances.has(id)); // un lot n'est couvert que si TOUTES ses instances le sont
    },
    grantsFor(userId, conversationId) {
      const out = [];
      for (const key of [...grants.keys()]) {
        const [u, c, tool] = JSON.parse(key);
        const g = u === userId && c === conversationId ? grantOf(key) : null;
        if (g) out.push({ tool, instances: g.instances === '*' ? '*' : [...g.instances], expiresAt: new Date(g.exp).toISOString() });
      }
      return out;
    },
    revokeGrants(conversationId) {
      for (const key of [...grants.keys()]) if (JSON.parse(key)[1] === conversationId) grants.delete(key);
    },
    cancelRun(runId) { for (const [id, p] of [...pending]) if (p.runId === runId) settle(id, 'cancelled', null); },
    pendingCount: () => pending.size,
  };
}
