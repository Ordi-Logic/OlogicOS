import { randomUUID } from 'node:crypto';
import { buildCatalog, scopeOf } from './tools.js';
import { normalizeConfig } from './validate.js';
import * as S from './store.js';

/**
 * Réveils différés du Co-Pilote : minuteurs (`timer`) et attentes de condition (`wait`), persistés dans `followups`.
 * À l'échéance, l'utilisateur est RELU (compte actif, jeton inchangé, rôle et modules courants) puis une exécution normale
 * de la conversation démarre : autorisations de session et cartes d'approbation s'appliquent comme en direct.
 */
export const MAX_PENDING = 5; // par conversation
export const MAX_CHAIN = 10; // réveils enchaînés sans message humain
const DEFAULT_TICK_MS = 15_000;
const BUSY_RETRY_MS = 30_000;
const OPS = new Set(['succeeds', 'exists', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains']);
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

export function normalizeCondition(c) {
  if (c === undefined || c === null) return { path: '', op: 'succeeds' };
  if (typeof c !== 'object' || Array.isArray(c) || !OPS.has(c.op)) return null;
  const path = typeof c.path === 'string' ? c.path.trim() : '';
  if (path.length > 200 || path.split('.').some((k) => FORBIDDEN.has(k))) return null;
  if (c.op === 'succeeds' || c.op === 'exists') return { path, op: c.op };
  if (!['string', 'number', 'boolean'].includes(typeof c.value) || String(c.value).length > 500) return null;
  return { path, op: c.op, value: c.value };
}

/** Évalue une condition sur le résultat (réussi) d'un outil. Aucun LLM, aucune évaluation de code. */
export function conditionMet(cond, result) {
  if (cond.op === 'succeeds') return true;
  let v = result;
  for (const k of cond.path ? cond.path.split('.') : []) {
    if (v === null || typeof v !== 'object' || !Object.hasOwn(v, k)) return false;
    v = v[k];
  }
  switch (cond.op) {
    case 'exists': return v !== null && v !== undefined;
    case 'eq': return String(v) === String(cond.value);
    case 'neq': return v !== undefined && String(v) !== String(cond.value);
    case 'contains': return Array.isArray(v) ? v.some((x) => String(x) === String(cond.value)) : typeof v === 'string' && v.includes(String(cond.value));
    default: {
      const a = Number(v); const b = Number(cond.value);
      if (v === null || v === '' || !Number.isFinite(a) || !Number.isFinite(b)) return false;
      return cond.op === 'gt' ? a > b : cond.op === 'gte' ? a >= b : cond.op === 'lt' ? a < b : a <= b;
    }
  }
}

const publicOf = (d) => ({
  id: d._id, kind: d.kind, instruction: d.instruction, dueAt: new Date(d.kind === 'wait' ? d.deadline : d.dueAt).toISOString(),
  ...(d.kind === 'wait' ? { tool: d.tool } : {}),
});

const REASONS = {
  timer: 'the delay you asked for has elapsed',
  met: 'the condition you were waiting for is now true',
  timeout: 'the maximum waiting time was reached and the condition is still NOT true',
  unavailable: 'the tool you were waiting on is no longer available to this user',
};
const wakeText = (d, reason) => [
  `[Automatic wake-up scheduled by you on ${new Date(d.createdAt).toISOString()}. This is not a new message from the user.]`,
  `Reason: ${REASONS[reason]}.`,
  ...(d.kind === 'wait' ? [`Watched tool: ${d.tool} ${JSON.stringify(d.args)}, condition: ${JSON.stringify(d.condition)}.`] : []),
  `What you planned to do: ${d.instruction}`,
  'Check the current state with tools now, then report to the user.',
].join('\n');

export function createFollowups(ctx, { runs, tickMs = Number(process.env.OLOGICOS_COPILOT_FOLLOWUP_TICK_MS) || DEFAULT_TICK_MS, now = () => Date.now() } = {}) {
  const col = () => ctx.db.collection('followups');
  const changed = (d) => {
    try { ctx.realtime.emitToUser(d.userId, 'ologicos-copilot.followups-changed', { conversationId: d.conversationId }); } catch { /* socket indisponible */ }
  };
  const set = (d, patch) => col().updateOne({ _id: d._id }, { $set: patch });

  /** → { id, dueAt } ou { error, message } (destiné au modèle). */
  async function create({ kind, userId, conversationId, instanceId, language, disabledModules, chain, instruction, delaySec, wait = null }) {
    if (chain >= MAX_CHAIN) return { error: 'chain_limit', message: `${MAX_CHAIN} automatic wake-ups already happened in a row. Report to the user and wait for their reply before scheduling another one.` };
    const open = (await col().find({ conversationId, status: 'pending' }).toArray()).length;
    if (open >= MAX_PENDING) return { error: 'too_many', message: `This conversation already has ${MAX_PENDING} pending checks. Cancel one first.` };
    const user = await ctx.users.resolve(userId);
    if (!user || user.isActive === false) return { error: 'not_permitted', message: 'Checks cannot be scheduled for this account.' };
    const t = now();
    const doc = {
      _id: randomUUID(), kind, status: 'pending', userId, conversationId, instanceId, language, disabledModules,
      tokenVersion: user.tokenVersion, chain: chain + 1, instruction, createdAt: new Date(t),
      ...(kind === 'wait'
        ? { ...wait, dueAt: new Date(t + wait.intervalSec * 1000), deadline: new Date(t + delaySec * 1000) }
        : { dueAt: new Date(t + delaySec * 1000) }),
    };
    await col().insertOne(doc);
    changed(doc);
    return { id: doc._id, ...(kind === 'wait' ? { checkEverySec: wait.intervalSec, giveUpAt: doc.deadline.toISOString() } : { dueAt: doc.dueAt.toISOString() }) };
  }

  async function cancel(id, match) {
    const d = await col().findOne({ _id: id, ...match });
    if (!d || !['pending', 'running'].includes(d.status)) return false;
    await set(d, { status: 'cancelled' });
    changed(d);
    return true;
  }

  async function actorFor(d) {
    const u = await ctx.users.resolve(d.userId);
    if (!u || u.isActive === false || u.tokenVersion !== d.tokenVersion) return null;
    return { id: d.userId, role: u.role, email: u.email, allowedModules: u.allowedModules };
  }

  /** Une échéance déjà réclamée (status `running`). */
  async function handle(d) {
    const finish = async (status) => { await set(d, { status }); changed(d); };
    const later = (ms) => col().updateOne({ _id: d._id, status: 'running' }, { $set: { status: 'pending', dueAt: new Date(now() + ms) } });

    const user = await actorFor(d);
    if (!user) return finish('cancelled');
    if (ctx.license && !ctx.license.hasFeature('ai-copilot')) return finish('failed');
    const conversation = await S.getConversation(ctx, d.conversationId);
    if (!conversation || conversation.userId !== d.userId) return finish('cancelled');
    let instance;
    try { instance = await ctx.getInstance(d.instanceId); } catch { return finish('failed'); }
    if (!instance.enabled) return finish('failed');

    let reason = 'timer';
    if (d.kind === 'wait') {
      const { tools } = await buildCatalog(ctx, { actor: user, mode: 'readonly', disabledModules: d.disabledModules });
      if (!tools.has(d.tool)) reason = 'unavailable';
      else {
        let r;
        try { r = await ctx.mcp.callTool(d.tool, d.args, { ...scopeOf(user), readOnly: true }); } catch { r = { isError: true }; }
        if (r.found && !r.isError && conditionMet(d.condition, r.value)) reason = 'met';
        else if (now() >= new Date(d.deadline).getTime()) reason = 'timeout';
        else return later(d.intervalSec * 1000);
      }
    }
    if (runs.isRunning(d.conversationId)) return later(BUSY_RETRY_MS);
    // Annulé pendant la vérification : rien ne part.
    if ((await col().findOne({ _id: d._id }))?.status !== 'running') return;
    if (runs.isRunning(d.conversationId)) return later(BUSY_RETRY_MS);
    runs.start({
      conversation, instance, config: normalizeConfig(instance.config), user,
      mode: ['admin', 'operator'].includes(user.role) ? 'full' : 'readonly',
      language: d.language, text: wakeText(d, reason), disabledModules: d.disabledModules, origin: 'followup', chain: d.chain,
    });
    await finish('done');
  }

  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const due = (await col().find({ status: 'pending' }).toArray()).filter((d) => new Date(d.dueAt).getTime() <= now());
      for (const d of due) {
        const claim = await col().updateOne({ _id: d._id, status: 'pending' }, { $set: { status: 'running' } });
        if (!claim.matchedCount) continue;
        try { await handle(d); } catch (e) {
          ctx.logger.warn({ code: e.code ?? 'FOLLOWUP_ERROR' }, 'Réveil du co-pilote en échec');
          await set(d, { status: 'failed' }).catch(() => {});
          changed(d);
        }
      }
    } catch (e) {
      ctx.logger.warn({ code: e.code ?? 'FOLLOWUP_TICK' }, 'Balayage des réveils en échec');
    } finally { ticking = false; }
  }

  return {
    create, cancel, tick,
    async listFor(conversationId) {
      return (await col().find({ conversationId, status: 'pending' }).toArray()).map(publicOf);
    },
    async cancelConversation(conversationId) {
      await col().updateMany({ conversationId, status: 'pending' }, { $set: { status: 'cancelled' } });
    },
    async start() {
      // Une échéance réclamée juste avant un arrêt redevient éligible.
      try { await col().updateMany({ status: 'running' }, { $set: { status: 'pending' } }); } catch (e) { ctx.logger.warn({ err: e.message }, 'Reprise des réveils ignorée'); }
      setInterval(() => void tick(), tickMs).unref();
    },
  };
}
