import { randomUUID } from 'node:crypto';
import { runAgent, historyOf, sessionOf } from './agent.js';
import { saveConversation, capMessages, listMemories } from './store.js';
import { buildLocalTools } from './local-tools.js';
import { countersOf, recordMetrics } from './metrics.js';
import { toolTrace } from './context.js';

// Un réveil peut tomber en l'absence de l'utilisateur : ses cartes d'approbation l'attendent bien plus longtemps qu'en direct.
const followupApprovalTtlMs = () => Number(process.env.OLOGICOS_COPILOT_FOLLOWUP_APPROVAL_TTL_MS) || 24 * 3600_000;

/**
 * Exécutions en arrière-plan (une par conversation). Chaque événement temps réel part vers l'utilisateur
 * demandeur uniquement (ctx.realtime.emitToUser), jamais vers le bus.
 */
export function createRuns(ctx, approvals, questions, getFollowups = () => null) {
  const byConversation = new Map(); // conversationId → { runId, userId, ac }
  const byRun = new Map();

  const isRunning = (conversationId) => byConversation.has(conversationId);

  /** Lance l'exécution ; retourne { runId } tout de suite. */
  function start({ conversation, instance, config, user, mode, language, text, disabledModules, origin = null, chain = 0, preapproval }) {
    const runId = randomUUID();
    const ac = new AbortController();
    const run = { runId, conversationId: conversation._id, userId: user.id, ac };
    byConversation.set(conversation._id, run);
    byRun.set(runId, run);

    const emit = (type, payload = {}) => {
      try { ctx.realtime.emitToUser(user.id, `ologicos-copilot.${type}`, { conversationId: conversation._id, runId, ...payload }); } catch { /* socket indisponible */ }
    };
    const approve = (req) => approvals.request({ ...req, runId, conversationId: conversation._id, userId: user.id, emit, ...(origin === 'followup' ? { ttlMs: followupApprovalTtlMs() } : {}) });
    const isGranted = (name, instanceId) => approvals.isGranted(user.id, conversation._id, name, instanceId);
    emit('run-started', { origin });

    (async () => {
      const parts = [];
      let status = 'done'; let errorCode = null; let usage = null; let result = null;
      const userMsg = { role: 'user', content: text, ts: new Date(), ...(origin ? { origin } : {}) };
      const base = conversation.messages ?? [];
      const session = sessionOf(conversation);
      try {
        await saveConversation(ctx, conversation._id, { status: 'running', instanceId: instance.id, messages: capMessages([...base, userMsg]) });
        const localTools = buildLocalTools(ctx, { actor: user, conversation, instance, runId, language, disabledModules, origin, chain, emit, questions, followups: getFollowups() });
        const memories = await listMemories(ctx, user.id);
        // Le workflow choisi pour la conversation prime ; celui de l'instance reste le repli (`instanceWorkflowId`).
        const turnConfig = conversation.workflowId ? { ...config, workflowId: conversation.workflowId, instanceWorkflowId: config.workflowId } : config;
        result = await runAgent({
          ctx, instance, config: turnConfig, history: historyOf(base), userText: text, language, actor: user, mode, disabledModules,
          signal: ac.signal, emit, approve, isGranted, preapproval, localTools, memories, parts, session, trace: toolTrace(base), interactive: origin !== 'followup',
        });
        status = result.status; usage = result.usage;
      } catch (e) {
        status = ac.signal.aborted ? 'cancelled' : 'error';
        errorCode = e.code ?? 'LLM_ERROR';
        if (status === 'error') { ctx.logger.warn({ code: errorCode }, 'Exécution du co-pilote en échec'); emit('error', { code: errorCode }); }
      } finally {
        approvals.cancelRun(runId);
        questions.cancelRun(runId);
        byConversation.delete(conversation._id); byRun.delete(runId);
        const content = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n\n');
        const assistant = { role: 'assistant', content, parts, status, ts: new Date(), ...(errorCode ? { errorCode } : {}), ...(usage ? { usage } : {}) };
        try {
          await saveConversation(ctx, conversation._id, { status: status === 'error' ? 'error' : 'idle', messages: capMessages([...base, userMsg, assistant]), sessionTools: session.tools, moduleIds: session.moduleIds, specialistIds: session.specialistIds, recipeId: session.recipeId ?? null });
        } catch (e) { ctx.logger.warn({ err: e.message }, 'Conversation non sauvegardée'); }
        await recordMetrics(ctx, countersOf(parts, result, status));
        emit('stream-done', { status, errorCode, usage });
      }
    })();
    return { runId };
  }

  return {
    start, isRunning,
    cancel(runId, user) {
      const r = byRun.get(runId);
      if (!r || (r.userId !== user.id && user.role !== 'admin')) return false;
      r.ac.abort();
      approvals.cancelRun(runId);
      questions.cancelRun(runId);
      return true;
    },
    runningFor: (conversationId) => byConversation.get(conversationId)?.runId ?? null,
  };
}
