import { randomUUID } from 'node:crypto';
import { buildCatalog, scopeOf } from './tools.js';
import { normalizeConfig } from './validate.js';
import { redactDeep } from './redact.js';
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
export const MAX_ACTIONS = 8;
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

/**
 * Détecte une promesse de retour différé (« je reviens dans 5 minutes », « I'll check back later ») dans une réponse.
 * Sert de garde-fou : sans réveil réellement programmé, une telle phrase est un mensonge pour l'utilisateur.
 */
const LATER_FR = /\b(je\s+(?:te\s+|vous\s+)?(?:reviens|reviendrai|repasse|repasserai|recontacte|recontacterai|re-?v[ée]rifie|re-?v[ée]rifierai|v[ée]rifierai|surveillerai|ferai\s+un\s+(?:point|suivi)|tiendrai\s+(?:au\s+courant|inform[ée]))|(?:je|on)\s+(?:reg|re)garde(?:rai)?\s+(?:de\s+nouveau|[àa]\s+nouveau)|je\s+reviens\s+vers)/i;
const LATER_EN = /\b(i(?:'ll|\s+will|\s+shall)\s+(?:be\s+back|come\s+back|get\s+back|check\s+(?:back|again|in)|re-?check|follow\s+up|circle\s+back|report\s+back|keep\s+(?:an\s+eye|you\s+posted))|i(?:'ll|\s+will)\s+(?:verify|monitor|look)\b[^.!?\n]*\b(?:later|again|in\s+\d+\s*(?:min|hour|sec)))/i;
export function promisesLater(text) {
  return typeof text === 'string' && text.length > 0 && (LATER_FR.test(text) || LATER_EN.test(text));
}

const publicOf = (d) => ({
  id: d._id, kind: d.kind, instruction: d.instruction, dueAt: new Date(d.kind === 'wait' ? d.deadline : d.dueAt).toISOString(),
  ...(d.kind === 'wait' ? { tool: d.tool } : {}),
  ...(d.actions?.length ? { actions: d.actions.map((a) => ({ ...a, args: redactDeep(a.args) })), preapproval: d.preapproval?.decision ?? null } : {}),
});

/** JSON à clés triées : deux appels sont « le même » quel que soit l'ordre des arguments produit par le modèle. */
const canonical = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

/** Sujet d'un réveil : une conversation n'en porte jamais deux pour le même sujet (même outil et arguments, ou même consigne). */
const subjectOf = (d) => (d.kind === 'wait' ? `wait ${d.tool} ${canonical(d.args)}` : `timer ${d.instruction}`);
const actionsKey = (actions = []) => canonical(actions.map(({ tool, args }) => ({ tool, args })));
const ACTIVE = new Set(['pending', 'running']);

/**
 * Décision de l'utilisateur sur les actions déclarées d'un réveil → résolveur pour la boucle de l'agent.
 * « approve » : chaque action déclarée passe UNE fois, à arguments identiques, et seulement si le réveil a lieu comme prévu
 * (ni délai dépassé, ni outil surveillé indisponible). « ask » : carte exigée pour ces outils, même avec une autorisation de session.
 */
export function preapprovalFor(d, reason) {
  const actions = d.actions ?? [];
  const decision = d.preapproval?.decision;
  if (!actions.length || !decision) return () => null;
  if (decision === 'ask') return (name) => (actions.some((a) => a.tool === name) ? 'ask' : null);
  if (reason !== 'timer' && reason !== 'met') return () => null;
  const left = actions.map((a) => `${a.tool} ${canonical(a.args)}`);
  return (name, args) => {
    const i = left.indexOf(`${name} ${canonical(args)}`);
    if (i < 0) return null;
    left.splice(i, 1);
    return { decision: 'preapproved', by: d.userId, at: new Date(d.preapproval.at).toISOString() };
  };
}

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
  ...(d.kind === 'wait' ? ['This wait is over and has been removed. If what you were waiting for is still not finished, call copilot_wait_for ONE time and end your turn.'] : []),
  ...(d.actions?.length ? [`Actions you declared when scheduling. If they are still appropriate, call them with exactly these arguments (the user's advance decision applies to these exact calls): ${JSON.stringify(d.actions.map(({ tool, args }) => ({ tool, args })))}`] : []),
  'Check the current state with tools now, then report to the user.',
].join('\n');

export function createFollowups(ctx, { runs, tickMs = Number(process.env.OLOGICOS_COPILOT_FOLLOWUP_TICK_MS) || DEFAULT_TICK_MS, now = () => Date.now() } = {}) {
  const col = () => ctx.db.collection('followups');
  const changed = (d) => {
    try { ctx.realtime.emitToUser(d.userId, 'ologicos-copilot.followups-changed', { conversationId: d.conversationId }); } catch { /* socket indisponible */ }
  };
  const set = (d, patch) => col().updateOne({ _id: d._id }, { $set: patch });

  const activeFor = async (conversationId) => (await col().find({ conversationId }).toArray()).filter((d) => ACTIVE.has(d.status));

  const receipt = (doc) => ({
    id: doc._id,
    ...(doc.kind === 'wait'
      ? { checkEverySec: doc.intervalSec, giveUpAt: new Date(doc.deadline).toISOString(), message: 'The wait is active and you will be woken up. End your turn now: do not call copilot_wait_for again and do not poll the tool yourself.' }
      : { dueAt: new Date(doc.dueAt).toISOString() }),
    ...(doc.actions?.length ? { approval: 'The user is shown these actions and can approve them in advance or choose to be asked when they run. Tell them so in one sentence; do not wait for the answer.' } : {}),
  });

  /** → { id, dueAt } ou { error, message } (destiné au modèle). Redemander un réveil de même sujet met à jour l'existant. */
  async function create({ kind, userId, conversationId, instanceId, language, disabledModules, chain, instruction, delaySec, wait = null, actions = [] }) {
    if (chain >= MAX_CHAIN) return { error: 'chain_limit', message: `${MAX_CHAIN} automatic wake-ups already happened in a row. Report to the user and wait for their reply before scheduling another one.` };
    const user = await ctx.users.resolve(userId);
    if (!user || user.isActive === false) return { error: 'not_permitted', message: 'Checks cannot be scheduled for this account.' };
    const t = now();
    const fields = {
      instanceId, language, disabledModules, tokenVersion: user.tokenVersion, instruction, actions,
      ...(kind === 'wait'
        ? { ...wait, deadline: new Date(t + delaySec * 1000) }
        : { dueAt: new Date(t + delaySec * 1000) }),
    };
    const active = await activeFor(conversationId);
    const subject = subjectOf({ kind, instruction, ...wait });
    const same = active.find((d) => d.userId === userId && subjectOf(d) === subject);
    if (same) {
      // L'accord donné à l'avance ne vaut que pour les actions que l'utilisateur a vues.
      const patch = { ...fields, preapproval: actionsKey(same.actions) === actionsKey(actions) ? same.preapproval ?? null : null };
      await set(same, patch);
      changed(same);
      return receipt({ ...same, ...patch });
    }
    if (active.length >= MAX_PENDING) return { error: 'too_many', message: `This conversation already has ${MAX_PENDING} pending checks. Cancel one first.` };
    const doc = {
      _id: randomUUID(), kind, status: 'pending', userId, conversationId, chain: chain + 1, createdAt: new Date(t),
      ...fields, preapproval: null,
      ...(kind === 'wait' ? { dueAt: new Date(t + wait.intervalSec * 1000) } : {}),
    };
    await col().insertOne(doc);
    changed(doc);
    return receipt(doc);
  }

  /** Décision du propriétaire sur les actions déclarées, modifiable tant que le réveil n'est pas parti. */
  async function decide(id, userId, decision) {
    const d = await col().findOne({ _id: id, userId });
    if (!d || !d.actions?.length || !['pending', 'running'].includes(d.status)) return false;
    const r = await col().updateOne({ _id: id, status: d.status }, { $set: { preapproval: { decision, at: new Date(now()) } } });
    if (!r.matchedCount) return false;
    changed(d);
    return true;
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
    // Relu juste avant de partir : annulation, ou pré-approbation donnée entre-temps.
    const current = await col().findOne({ _id: d._id });
    if (current?.status !== 'running') return;
    // Terminé AVANT de réveiller l'IA : la puce a disparu quand l'exécution démarre, et une nouvelle attente peut être posée.
    await finish('done');
    if (runs.isRunning(d.conversationId)) { await set(d, { status: 'pending' }); return changed(d); }
    runs.start({
      conversation, instance, config: normalizeConfig(instance.config), user,
      mode: ['admin', 'operator'].includes(user.role) ? 'full' : 'readonly',
      language: d.language, text: wakeText(d, reason), disabledModules: d.disabledModules, origin: 'followup', chain: d.chain, preapproval: preapprovalFor(current, reason),
    });
  }

  /** Filet de sécurité (dont les doublons créés par une version antérieure) : on garde le plus récent de chaque sujet. */
  async function withoutDuplicates(pending) {
    const kept = new Map();
    const newestFirst = [...pending].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    for (const d of newestFirst) {
      const key = JSON.stringify([d.userId, d.conversationId, subjectOf(d)]);
      if (!kept.has(key)) { kept.set(key, d); continue; }
      await col().updateOne({ _id: d._id, status: 'pending' }, { $set: { status: 'cancelled' } });
      changed(d);
    }
    return [...kept.values()];
  }

  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const due = (await withoutDuplicates(await col().find({ status: 'pending' }).toArray())).filter((d) => new Date(d.dueAt).getTime() <= now());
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
    create, cancel, decide, tick,
    async listFor(conversationId) {
      return (await activeFor(conversationId)).map(publicOf);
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
