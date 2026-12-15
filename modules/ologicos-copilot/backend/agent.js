import { providerOf } from './providers/index.js';
import { buildCatalog, toLlmTools } from './tools.js';
import { buildSystemPrompt } from './prompt.js';
import { redactDeep, boundedJson } from './redact.js';
import { routeIntent, BASE_TOOLS } from './router.js';
import { resolveSpecialists, GENERAL } from './specialists.js';
import { getSpecialistSettings } from './store.js';

// Outil virtuel : permet au modèle principal de charger des outils du catalogue AUTORISÉ que le routeur n'avait pas retenus.
export const REQUEST_TOOL = 'copilot_request_tools';
const EXTRA_BUDGET = 8;
const requestToolDef = {
  name: REQUEST_TOOL, moduleId: null, readOnly: true, destructive: false, virtual: true,
  description: 'Load additional tools that are not currently loaded, by exact name or by a short keyword search (max 8 per conversation turn). Has no side effect.',
  inputSchema: { type: 'object', additionalProperties: false, properties: { tools: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 64 } }, search: { type: 'string', maxLength: 80 } } },
};

const LIMIT_NOTICE = '\n[SYSTEM NOTICE: the tool-call budget is exhausted. Answer now with what you have, without calling any more tools.]';
const MAX_HISTORY = 30;

/** Messages persistés → historique texte pour le LLM (les échanges d'outils des tours précédents sont résumés par la réponse). */
export function historyOf(messages = []) {
  return messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-MAX_HISTORY).map((m) => ({ role: m.role, content: m.content }));
}

/**
 * Boucle ReAct / tool-calling en flux.
 * - `emit(type, payload)` : diffusion temps réel (no-op en mode MCP) ;
 * - `approve(req)` : Promise<{decision, by, at}> pour les outils modificateurs (jamais appelé en lecture seule) ;
 * - `parts` (mutable) : suite ordonnée { type:'text'|'tool' } reconstituant la réponse, conservée même en cas d'échec.
 * Retourne { status: 'done'|'limit'|'cancelled', text, iterations, toolsUsed, usage } ; lève LlmError si le fournisseur échoue.
 */
export async function runAgent({
  ctx, instance, config, history = [], userText, language = 'fr', actor, mode = 'full', disabledModules = [],
  signal, emit = () => {}, approve = null, parts = [], now = new Date(),
}) {
  const provider = providerOf(config.providerType);
  const { tools: allowed } = await buildCatalog(ctx, { actor: actor.id, mode, disabledModules });

  // Télémétrie du pipeline : étapes conservées dans `parts` (relecture) et diffusées en direct.
  const steps = [];
  parts.push({ type: 'pipeline', steps });
  const step = (name, status, data = {}) => {
    const s = { step: name, status, ts: new Date().toISOString(), ...data };
    const i = name === 'extend' ? -1 : steps.findIndex((x) => x.step === name);
    if (i >= 0) steps[i] = s; else steps.push(s);
    emit('pipeline-step', s);
  };

  // Étape 1 : routage d'intention (repli `general` + outils de base en cas d'échec). Le catalogue `allowed` reste la seule autorité.
  const specialists = resolveSpecialists(await getSpecialistSettings(ctx));
  let active = allowed; let specialist = null; let routed = false;
  if (config.routingEnabled && allowed.size > 0) {
    routed = true;
    step('intent', 'running', { model: config.intent.modelName, total: allowed.size });
    const route = await routeIntent({ ctx, config, userText, history, tools: allowed, specialists, signal });
    active = new Map([...BASE_TOOLS, ...route.toolNames].filter((n) => allowed.has(n)).map((n) => [n, allowed.get(n)]));
    specialist = specialists.find((x) => x.id === route.specialistId) ?? specialists.find((x) => x.id === GENERAL);
    step('intent', route.fallback ? 'fallback' : 'ok', {
      model: route.model, durationMs: route.durationMs, specialistId: specialist.id, tools: [...active.keys()], loaded: active.size, total: allowed.size,
      reasoning: route.reasoning, confidence: route.confidence, reason: route.reason,
    });
    step('specialist', 'ok', { specialistId: specialist.id });
    if (allowed.size > active.size) active.set(REQUEST_TOOL, requestToolDef);
  }
  let extraLeft = EXTRA_BUDGET;
  const extend = (args) => {
    const names = [];
    for (const n of Array.isArray(args?.tools) ? args.tools : []) if (typeof n === 'string' && allowed.has(n) && !active.has(n)) names.push(n);
    const words = String(args?.search ?? '').toLowerCase().split(/[^a-z0-9_]+/).filter((w) => w.length > 2);
    if (words.length) {
      const scored = [...allowed.values()].filter((t) => !active.has(t.name) && !names.includes(t.name))
        .map((t) => ({ t, n: words.filter((w) => `${t.name} ${t.description}`.toLowerCase().includes(w)).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
      names.push(...scored.map((x) => x.t.name));
    }
    const added = [...new Set(names)].slice(0, extraLeft);
    for (const n of added) active.set(n, allowed.get(n));
    extraLeft -= added.length;
    if (extraLeft <= 0) active.delete(REQUEST_TOOL);
    if (added.length) step('extend', 'ok', { tools: added });
    return added;
  };

  const modsRes = await ctx.mcp.callTool('ologicos_list_modules', {}, { actor: actor.id, readOnly: true });
  const modules = (modsRes.isError ? [] : modsRes.value ?? []).filter((m) => m.status === 'loaded' && !disabledModules.includes(m.id));
  const system = buildSystemPrompt({ language, modules, now, mode, override: config.systemPromptOverride, toolCount: active.size - (active.has(REQUEST_TOOL) ? 1 : 0), specialist, routed });

  let instanceNames = null; // chargé à la demande (carte d'approbation)
  const nameOf = async (id) => {
    if (!id) return null;
    if (!instanceNames) {
      const r = await ctx.mcp.callTool('ologicos_list_instances', {}, { actor: actor.id, readOnly: true });
      instanceNames = new Map((r.isError ? [] : r.value ?? []).map((i) => [i.instanceId, i.name]));
    }
    return instanceNames.get(id) ?? null;
  };

  const messages = [...history, { role: 'user', content: userText }];
  const maxIter = config.maxToolIterations;
  const toolsUsed = []; const usage = { in: 0, out: 0 };
  let iterations = 0; let status = 'done'; let finalText = '';

  async function executeCall(tc) {
    const def = active.get(tc.name);
    const argsMasked = redactDeep(tc.args);
    const part = { type: 'tool', id: tc.id, name: tc.name, moduleId: def?.moduleId ?? null, args: argsMasked, status: 'running' };
    parts.push(part);
    emit('tool-executing', { callId: tc.id, name: tc.name, moduleId: part.moduleId, args: argsMasked, instanceId: tc.args?.instanceId ?? null });

    const finish = (st, value, durationMs = 0) => {
      const text = boundedJson(redactDeep(value));
      Object.assign(part, { status: st, durationMs, result: text });
      emit('tool-result', { callId: tc.id, status: st, durationMs, result: text });
      return text;
    };

    if (!def) return finish('error', { error: 'unknown_or_disabled_tool', message: `Tool "${tc.name}" is not available.` });
    if (tc.argsError) return finish('error', { error: 'invalid_arguments', message: 'Tool arguments were not valid JSON.' });
    if (def.virtual) {
      const loaded = extend(tc.args);
      return finish('ok', { loaded, message: loaded.length ? 'These tools are now available.' : 'No additional matching tool is available.' });
    }

    // Politique globale (Paramètres système) : par défaut, tout outil destructif exige une confirmation humaine ; l'option
    // d'instance peut, en plus, l'exiger pour tous les outils modificateurs.
    const confirmDestructive = ctx.policy?.get().confirmDestructiveTools !== false;
    const needsApproval = !def.readOnly && ((def.destructive && confirmDestructive) || config.requireApprovalForDangerousTools);
    if (needsApproval) {
      if (!approve || mode === 'readonly') return finish('rejected', { error: 'not_permitted', message: 'This action is not permitted in the current mode.' });
      const instanceId = tc.args?.instanceId ?? null;
      const decision = await approve({ callId: tc.id, name: tc.name, moduleId: def.moduleId, destructive: def.destructive, args: tc.args, argsMasked, instanceId, instanceName: await nameOf(instanceId) });
      part.approval = { decision: decision.decision, by: decision.by, at: decision.at };
      if (decision.decision !== 'approved') {
        const why = decision.decision === 'rejected' ? 'rejected_by_admin' : decision.decision === 'expired' ? 'approval_expired' : 'cancelled';
        return finish('rejected', { error: why, message: 'The administrator did not approve this action: it was NOT executed. Do not retry it; propose alternatives.' });
      }
    }

    const started = Date.now();
    let r;
    try {
      r = await ctx.mcp.callTool(tc.name, tc.args, { actor: actor.id, readOnly: mode === 'readonly', signal });
    } catch (e) {
      r = { found: true, isError: true, message: e.message };
    }
    const durationMs = r.durationMs ?? Date.now() - started;
    toolsUsed.push(tc.name);
    if (!def.readOnly) {
      try {
        ctx.events.emit('ologicos-copilot.tool-audit', {
          tool: tc.name, moduleId: def.moduleId, userId: actor.id, outcome: r.isError ? 'error' : 'ok', durationMs,
          approvedBy: part.approval?.by ?? null, argKeys: Object.keys(tc.args ?? {}),
        }, { instanceId: tc.args?.instanceId ?? null, severity: 'warning', persist: true });
      } catch { /* l'audit ne doit jamais casser la boucle */ }
    }
    if (!r.found) return finish('error', { error: 'unknown_or_disabled_tool' }, durationMs);
    return r.isError ? finish('error', { error: 'tool_error', message: r.message }, durationMs) : finish('ok', r.value, durationMs);
  }

  for (;;) {
    if (signal?.aborted) { status = 'cancelled'; break; }
    const llmTools = toLlmTools(active);
    const allowTools = iterations < maxIter && llmTools.length > 0;
    let live = '';
    let r;
    const turnStart = Date.now();
    step('synthesis', 'running', { model: config.modelName });
    try {
      r = await provider.chat({
        ctx, config, system, messages, tools: allowTools ? llmTools : [], signal,
        onText: (t) => { live += t; emit('stream-chunk', { text: t }); },
      });
    } catch (e) {
      if (live) parts.push({ type: 'text', text: live });
      if (signal?.aborted) { status = 'cancelled'; break; }
      step('synthesis', 'error', { model: config.modelName, durationMs: Date.now() - turnStart, code: e.code ?? 'LLM_ERROR' });
      throw e;
    }
    usage.in += r.usage?.in ?? 0; usage.out += r.usage?.out ?? 0;
    if (!r.toolCalls.length || !allowTools) {
      const estimated = !r.usage?.out;
      step('synthesis', 'ok', { model: config.modelName, durationMs: Date.now() - turnStart, tokens: { in: r.usage?.in ?? 0, out: r.usage?.out || Math.ceil((r.text?.length ?? 0) / 4), estimated } });
    }
    if (r.text) { parts.push({ type: 'text', text: r.text }); finalText += (finalText ? '\n\n' : '') + r.text; }

    if (!r.toolCalls.length) { if (iterations >= maxIter) status = 'limit'; break; }
    if (!allowTools) { status = 'limit'; break; } // le modèle insiste malgré l'absence d'outils

    messages.push({ role: 'assistant', content: r.text, toolCalls: r.toolCalls });
    const last = r.toolCalls.length - 1;
    for (const [i, tc] of r.toolCalls.entries()) {
      if (signal?.aborted) { status = 'cancelled'; break; }
      const text = await executeCall(tc);
      messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: text + (i === last && iterations + 1 >= maxIter ? LIMIT_NOTICE : '') });
    }
    if (status === 'cancelled') break;
    iterations += 1;
  }
  const syn = steps.find((x) => x.step === 'synthesis');
  if (syn?.status === 'running') step('synthesis', 'cancelled', { model: config.modelName });
  return { status, text: finalText, iterations, toolsUsed, usage, specialist: specialist?.id ?? null };
}
