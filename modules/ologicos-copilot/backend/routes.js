import { providerOf, LlmError } from './providers/index.js';
import { buildCatalog } from './tools.js';
import * as S from './store.js';
import { validateMessage, validateBaseUrl, normalizeConfig, langOf, stringList, ID, TOOL_NAME } from './validate.js';
import { redactDeep, boundedJson, MASK } from './redact.js';
import { resolveSpecialists, validateSpecialistSettings } from './specialists.js';
import { parseRoutingJson, ROUTER_MAX_TOKENS } from './router.js';
import { runAgent } from './agent.js';
import { DEFAULT_WORKFLOW, BUILTIN_ID, MAX_WORKFLOWS, validateWorkflow } from './workflow/schema.js';

const str = (max = 255) => ({ type: 'string', maxLength: max });
const httpError = (statusCode, error) => Object.assign(new Error(error), { statusCode });
const userOf = (req) => ({ id: String(req.currentUser._id ?? req.currentUser.id), role: req.currentUser.role, email: req.currentUser.email, allowedModules: req.currentUser.allowedModules });
// Administrateur / opérateur : outils modificateurs (avec approbation). Les autres rôles : diagnostic en lecture seule.
const modeOf = (user) => (['admin', 'operator'].includes(user.role) ? 'full' : 'readonly');

export async function createRoutes(ctx, { approvals, questions, followups, runs }) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  /** Fonctionnalité de licence (`ctx.license`, permission license:read) : 402 si l'édition ne l'inclut pas. Jamais appliqué à la supervision existante. */
  const needs = (feature) => async (_req, reply) => {
    if (ctx.license && !ctx.license.hasFeature(feature)) {
      return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', message: 'LICENSE_FEATURE_REQUIRED', feature, edition: ctx.license.getStatus().edition });
    }
  };

  // ── Conversations ──────────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/chat', {
    preHandler: needs('ai-copilot'),
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: str(64) } },
      body: { type: 'object', required: ['message'], additionalProperties: false, properties: {
        message: { type: 'string' }, conversationId: str(64), language: { enum: ['fr', 'en'] },
        disabledModules: { type: 'array', maxItems: 100, items: str(40) }, workflowId: { type: ['string', 'null'], maxLength: 64 },
      } },
    },
  }, async (req, reply) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
    if (!inst.enabled) throw httpError(409, 'instance_disabled');
    const bad = validateMessage(req.body.message);
    if (bad) throw httpError(400, bad);
    const config = normalizeConfig(inst.config);
    const user = userOf(req);
    // Workflow de la conversation : `undefined` = inchangé ; vide/null = hériter de l'instance ; sinon intégré ou publié (404 sinon).
    let wid;
    if (req.body.workflowId !== undefined) {
      wid = req.body.workflowId || null;
      if (wid && wid !== BUILTIN_ID) {
        const d = ID.test(wid) ? await S.getWorkflow(ctx, wid) : null;
        if (!d?.workflow || d.published === false) throw httpError(404, 'workflow_not_found');
      }
    }
    let conv;
    if (req.body.conversationId) {
      if (!ID.test(req.body.conversationId)) throw httpError(404, 'not_found');
      conv = await S.getConversation(ctx, req.body.conversationId);
      if (!conv || conv.userId !== user.id) throw httpError(404, 'not_found');
      if (runs.isRunning(conv._id)) throw httpError(409, 'run_in_progress');
      if (wid !== undefined && (wid ?? null) !== (conv.workflowId ?? null)) { await S.saveConversation(ctx, conv._id, { workflowId: wid }); conv.workflowId = wid; }
    } else {
      const title = req.body.message.trim().replace(/\s+/g, ' ').slice(0, 60);
      conv = await S.createConversation(ctx, { userId: user.id, instanceId: inst.id, language: langOf(req.body.language), title, workflowId: wid ?? null });
    }
    const { runId } = runs.start({
      conversation: conv, instance: inst, config, user, mode: modeOf(user), language: langOf(req.body.language),
      text: req.body.message.trim(), disabledModules: req.body.disabledModules ?? [],
    });
    return reply.code(202).send({ conversationId: conv._id, runId, mode: modeOf(user) });
  });

  router.post('/runs/:runId/cancel', { schema: { params: { type: 'object', required: ['runId'], properties: { runId: str(64) } } } }, async (req) => {
    if (!runs.cancel(req.params.runId, userOf(req))) throw httpError(404, 'not_found');
    return { ok: true };
  });

  router.get('/conversations', { schema: { querystring: { type: 'object', properties: { all: { type: 'boolean' } } } } }, async (req) => {
    const user = userOf(req);
    const list = await S.listConversations(ctx, user.role === 'admin' && req.query.all ? {} : { userId: user.id });
    // `attention` : une approbation, une question ou une pré-approbation attend l'utilisateur dans cette conversation.
    const attention = async (id) => approvals.pendingFor(id).length > 0 || questions.pendingFor(id).length > 0
      || (!!followups && (await followups.listFor(id)).some((f) => f.actions && !f.preapproval));
    return { conversations: await Promise.all(list.map(async (c) => ({ ...c, attention: await attention(c.id) }))) };
  });
  const owned = async (req) => {
    const id = req.params.id;
    const c = ID.test(id) ? await S.getConversation(ctx, id) : null;
    const user = userOf(req);
    if (!c || (c.userId !== user.id && user.role !== 'admin')) throw httpError(404, 'not_found');
    return c;
  };
  const convParams = { type: 'object', required: ['id'], properties: { id: str(64) } };
  router.get('/conversations/:id', { schema: { params: convParams } }, async (req) => {
    const c = await owned(req);
    const user = userOf(req);
    return {
      id: c._id, title: c.title, instanceId: c.instanceId, status: c.status, language: c.language, updatedAt: c.updatedAt, messages: c.messages,
      workflowId: c.workflowId ?? null, sessionTools: c.sessionTools ?? [], specialistIds: c.specialistIds ?? [], running: runs.isRunning(c._id), runId: runs.runningFor(c._id),
      tasks: c.tasks ?? [], followups: followups ? await followups.listFor(c._id) : [], grants: approvals.grantsFor(user.id, c._id),
      // En attente d'une réponse humaine : permet de reprendre la main après un rechargement ou un réveil survenu fenêtre fermée.
      pending: { approvals: approvals.pendingFor(c._id), questions: c.userId === user.id ? questions.pendingFor(c._id) : [] },
    };
  });
  router.delete('/conversations/:id/grants', { schema: { params: convParams } }, async (req) => {
    const c = await owned(req);
    approvals.revokeGrants(c._id);
    return { ok: true };
  });
  router.delete('/conversations/:id', { schema: { params: convParams } }, async (req) => {
    const c = await owned(req);
    if (runs.isRunning(c._id)) throw httpError(409, 'run_in_progress');
    await S.deleteConversation(ctx, c._id);
    approvals.revokeGrants(c._id);
    await followups?.cancelConversation(c._id);
    return { ok: true };
  });

  // ── Questions posées par l'assistant, réveils programmés, mémoire ──────────────────────────────
  const idParams = (key) => ({ type: 'object', required: [key], properties: { [key]: str(64) } });
  router.post('/questions/:questionId/answer', {
    schema: { params: idParams('questionId'), body: { type: 'object', additionalProperties: false, properties: { answers: { type: 'object', maxProperties: 8 }, skip: { type: 'boolean' } } } },
  }, async (req) => {
    const r = questions.answer(req.params.questionId, userOf(req), req.body ?? {});
    if (r === 'invalid') throw httpError(400, 'invalid_answers');
    if (!r) throw httpError(404, 'not_found'); // inconnue, expirée ou d'un autre utilisateur
    return { ok: true };
  });
  router.delete('/followups/:followupId', { schema: { params: idParams('followupId') } }, async (req) => {
    const user = userOf(req);
    if (!followups || !ID.test(req.params.followupId) || !await followups.cancel(req.params.followupId, user.role === 'admin' ? {} : { userId: user.id })) throw httpError(404, 'not_found');
    return { ok: true };
  });
  router.post('/followups/:followupId/preapproval', {
    schema: { params: idParams('followupId'), body: { type: 'object', required: ['decision'], additionalProperties: false, properties: { decision: { enum: ['approve', 'ask'] } } } },
    ...act,
  }, async (req) => {
    if (!followups || !ID.test(req.params.followupId) || !await followups.decide(req.params.followupId, userOf(req).id, req.body.decision)) throw httpError(404, 'not_found');
    return { ok: true };
  });
  router.get('/memories', async (req) => ({ items: await S.listMemories(ctx, userOf(req).id) }));
  router.delete('/memories/:memoryId', { schema: { params: idParams('memoryId') } }, async (req) => {
    if (!ID.test(req.params.memoryId) || !await S.deleteMemory(ctx, userOf(req).id, req.params.memoryId)) throw httpError(404, 'not_found');
    return { ok: true };
  });

  // ── Approbations (Human-in-the-Loop) ───────────────────────────────────────────────────────────
  for (const [verb, decision] of [['approve', 'approved'], ['reject', 'rejected']]) {
    router.post(`/approvals/:approvalId/${verb}`, { schema: { params: { type: 'object', required: ['approvalId'], properties: { approvalId: str(64) } } }, ...act }, async (req) => {
      const r = approvals.decide(req.params.approvalId, decision, userOf(req), req.body?.secrets ?? null, req.body?.grant ?? null);
      if (r === 'secrets_required') throw httpError(400, 'secrets_required');
      if (!r) throw httpError(404, 'not_found'); // inconnue, expirée ou d'un autre utilisateur
      return { ok: true, decision };
    });
  }

  // ── Inspecteur MCP & politique ─────────────────────────────────────────────────────────────────
  router.get('/tools', async (req) => {
    const user = userOf(req);
    const { all, policy } = await buildCatalog(ctx, { actor: user, mode: modeOf(user) });
    const modules = {};
    for (const t of all) {
      const k = t.moduleId ?? 'core';
      modules[k] ??= { id: k, toolCount: 0, activeCount: 0, denied: t.moduleId ? policy.deniedModules.includes(t.moduleId) : false };
      modules[k].toolCount += 1; if (t.allowed) modules[k].activeCount += 1;
    }
    return {
      activeCount: all.filter((t) => t.allowed).length, policy, modules: Object.values(modules),
      tools: all.map((t) => ({ name: t.name, moduleId: t.moduleId, description: t.description, inputSchema: t.inputSchema, readOnly: t.readOnly, destructive: t.destructive, allowed: t.allowed, deniedBy: t.deniedBy })),
    };
  });

  router.put('/tools/policy', {
    schema: { body: { type: 'object', required: ['deniedModules', 'deniedTools'], additionalProperties: false, properties: {
      deniedModules: { type: 'array', maxItems: 200, items: str(80) }, deniedTools: { type: 'array', maxItems: 500, items: str(80) } } } },
    ...admin,
  }, async (req) => {
    if (!stringList(req.body.deniedModules) || !stringList(req.body.deniedTools, 500)) throw httpError(400, 'invalid_policy');
    const policy = { deniedModules: [...new Set(req.body.deniedModules)], deniedTools: [...new Set(req.body.deniedTools)] };
    await S.setPolicy(ctx, policy);
    return policy;
  });

  // MCP Inspector : appel manuel d'un outil (administrateur ; confirmation explicite pour un outil non « lecture seule »).
  router.post('/tools/:name/test', {
    schema: { params: { type: 'object', required: ['name'], properties: { name: str(64) } },
      body: { type: 'object', additionalProperties: false, properties: { args: { type: 'object' }, confirm: { type: 'boolean' } } } },
    ...admin,
  }, async (req) => {
    const user = userOf(req);
    const name = req.params.name;
    const tool = TOOL_NAME.test(name) ? ctx.mcp.listTools({ actor: `inspector:${user.id}` }).find((t) => t.name === name && !t.name.startsWith('ologicos_copilot_')) : null;
    if (!tool) throw httpError(404, 'unknown_tool');
    if (!tool.readOnly && req.body?.confirm !== true) throw httpError(409, 'confirmation_required');
    const args = req.body?.args ?? {};
    if (boundedJson(args, 50_000).length > 50_000) throw httpError(400, 'args_too_large');
    const r = await ctx.mcp.callTool(name, args, { actor: `inspector:${user.id}` });
    if (!tool.readOnly) {
      try { ctx.events.emit('ologicos-copilot.tool-audit', { tool: name, moduleId: tool.moduleId, userId: user.id, outcome: r.isError ? 'error' : 'ok', durationMs: r.durationMs ?? 0, approvedBy: user.id, argKeys: Object.keys(args), inspector: true }, { instanceId: args.instanceId ?? null, severity: 'warning', persist: true }); } catch { /* audit best-effort */ }
    }
    return r.isError || !r.found
      ? { isError: true, message: r.message ?? 'unknown_tool', durationMs: r.durationMs ?? 0 }
      : { isError: false, result: boundedJson(redactDeep(r.value), 50_000), durationMs: r.durationMs ?? 0 };
  });

  // ── Spécialistes (lecture : tous rôles, sans prompt interne ; addendum visible et modifiable par l'admin) ─────────
  router.get('/specialists', async (req) => {
    const user = userOf(req);
    const list = resolveSpecialists(await S.getSpecialistSettings(ctx));
    return { specialists: list.map((x) => ({ id: x.id, icon: x.icon, enabled: x.enabled, moduleIds: x.moduleIds, ...(user.role === 'admin' ? { addendum: x.addendum } : {}) })) };
  });
  router.put('/specialists', {
    schema: { body: { type: 'object', required: ['items'], additionalProperties: false, properties: { items: { type: 'object', maxProperties: 20 } } } },
    ...admin,
  }, async (req) => {
    const v = validateSpecialistSettings(req.body);
    if (!v) throw httpError(400, 'invalid_specialists');
    const current = await S.getSpecialistSettings(ctx);
    await S.setSpecialistSettings(ctx, { items: { ...current.items, ...v.items } });
    return { ok: true };
  });

  // ── Workflows de raisonnement (lecture : admin/opérateur, qui choisissent celui d'une instance ; écriture : admin) ──────
  const summary = (w, published = true) => ({ id: w.id, name: w.name, description: w.description, published, builtin: w.id === BUILTIN_ID, nodeCount: w.nodes.length });
  router.get('/workflows', act, async () => {
    const docs = await S.listWorkflows(ctx);
    return { workflows: [summary(DEFAULT_WORKFLOW), ...docs.filter((d) => d.workflow).map((d) => summary(d.workflow, d.published !== false))] };
  });
  router.get('/workflows/:workflowId', { schema: { params: idParams('workflowId') }, ...act }, async (req) => {
    if (req.params.workflowId === BUILTIN_ID) return { workflow: DEFAULT_WORKFLOW, published: true, builtin: true };
    const doc = await S.getWorkflow(ctx, req.params.workflowId);
    if (!doc?.workflow) throw httpError(404, 'workflow_not_found');
    return { workflow: doc.workflow, published: doc.published !== false, builtin: false, version: doc.version ?? 1 };
  });
  router.put('/workflows/:workflowId', {
    schema: { params: idParams('workflowId'), body: { type: 'object', required: ['workflow'], additionalProperties: false, properties: { workflow: { type: 'object' }, published: { type: 'boolean' } } } },
    ...admin,
  }, async (req) => {
    const id = req.params.workflowId;
    if (id === BUILTIN_ID) throw httpError(400, 'builtin_readonly');
    const v = validateWorkflow({ ...req.body.workflow, id });
    if (v.error) throw httpError(400, v.error);
    if (!await S.getWorkflow(ctx, id) && await S.countWorkflows(ctx) >= MAX_WORKFLOWS) throw httpError(400, 'too_many_workflows');
    const user = userOf(req);
    await S.putWorkflow(ctx, v.workflow, { published: req.body.published !== false, userId: user.id });
    try { ctx.events.emit('ologicos-copilot.workflow-saved', { workflowId: id, userId: user.id, nodeCount: v.workflow.nodes.length }, { instanceId: null, severity: 'info', persist: true }); } catch { /* l'audit ne doit jamais casser la route */ }
    return { ok: true, workflow: v.workflow };
  });
  // Exécution à blanc : le graphe fourni (même non enregistré) est validé puis parcouru jusqu'à l'exécuteur, avec le catalogue
  // réel de l'administrateur. Un seul appel au modèle de routage ; le modèle principal et les outils ne sont JAMAIS appelés.
  router.post('/workflows/test', {
    preHandler: [admin.preHandler, needs('ai-copilot')],
    schema: { body: { type: 'object', required: ['instanceId', 'message', 'workflow'], additionalProperties: false, properties: { instanceId: str(64), message: { type: 'string' }, workflow: { type: 'object' }, language: { enum: ['fr', 'en'] } } } },
  }, async (req) => {
    const bad = validateMessage(req.body.message);
    if (bad) throw httpError(400, bad);
    const v = validateWorkflow({ ...req.body.workflow, id: ID.test(String(req.body.workflow?.id ?? '')) ? req.body.workflow.id : 'test' });
    if (v.error) throw httpError(400, v.error);
    const inst = await getInstance(req.body.instanceId); // 404 si étrangère au module
    const user = userOf(req);
    const started = Date.now();
    const r = await runAgent({
      ctx, instance: inst, config: normalizeConfig(inst.config), userText: req.body.message.trim(), language: langOf(req.body.language),
      actor: user, mode: modeOf(user), signal: AbortSignal.timeout(130_000), planOnly: true, workflowOverride: v.workflow,
    });
    return { ...r, durationMs: Date.now() - started, path: r.steps.find((s) => s.step === 'intent')?.workflow?.path ?? [] };
  });
  router.delete('/workflows/:workflowId', { schema: { params: idParams('workflowId') }, ...admin }, async (req) => {
    if (req.params.workflowId === BUILTIN_ID) throw httpError(400, 'builtin_readonly');
    await S.deleteWorkflow(ctx, req.params.workflowId);
    return { ok: true };
  });

  // ── Prompts rapides de l'utilisateur connecté (l'identifiant vient du jeton, jamais de la requête) ──────────────
  router.get('/prompts', async (req) => ({ items: await S.getUserPrompts(ctx, userOf(req).id) }));
  router.put('/prompts', {
    schema: { body: { type: 'object', required: ['items'], additionalProperties: false, properties: { items: {
      type: ['array', 'null'], maxItems: 12, items: { type: 'object', required: ['label', 'text'], additionalProperties: false, properties: {
        label: { type: 'string', minLength: 1, maxLength: 60 }, text: { type: 'string', minLength: 1, maxLength: 2000 } } } } } } },
  }, async (req) => {
    const items = req.body.items === null ? null : (req.body.items ?? []).map((p) => ({ label: p.label.trim(), text: p.text.trim() }));
    if (items?.some((p) => !p.label || !p.text)) throw httpError(400, 'invalid_prompts');
    await S.setUserPrompts(ctx, userOf(req).id, items);
    return { items };
  });

  // ── Test de connexion LLM ──────────────────────────────────────────────────────────────────────
  router.post('/test-connection', {
    schema: { body: { type: 'object', required: ['config'], additionalProperties: false, properties: { instanceId: str(64), config: { type: 'object' }, target: { enum: ['main', 'intent'] } } } },
    ...admin,
  }, async (req) => {
    const input = req.body.config ?? {};
    let stored = null;
    if (req.body.instanceId) stored = await getInstance(req.body.instanceId); // 404 si hors module
    // Le secret stocké n'est réutilisé que si l'URL de base est inchangée (jamais renvoyé).
    const reuse = stored && stored.config?.baseUrl === input.baseUrl && (!input.apiKey || input.apiKey === MASK);
    const normalized = normalizeConfig({
      ...input, apiKey: reuse ? stored.config.apiKey : (input.apiKey === MASK ? undefined : input.apiKey),
      // Clé du routeur : réutilisée seulement si l'URL du routeur est inchangée.
      intentApiKey: input.intentApiKey && input.intentApiKey !== MASK ? input.intentApiKey
        : (stored && stored.config?.intentBaseUrl === input.intentBaseUrl ? stored.config.intentApiKey : undefined),
    });
    const probeIntent = req.body.target === 'intent';
    const config = probeIntent ? { ...normalized.intent } : normalized;
    const out = { ok: false, reachable: false, modelListed: null, modelFound: null, toolCalling: null, models: [], latencyMs: null, code: null, warnings: [] };
    if (!config.baseUrl || validateBaseUrl(config.baseUrl)) return { ...out, code: 'invalid_base_url' };
    if (!config.modelName) return { ...out, code: 'model_required' };
    if (config.providerType !== 'ollama' && new URL(config.baseUrl).protocol === 'http:' && config.apiKey) out.warnings.push('cleartext_api_key');
    const provider = providerOf(config.providerType);
    const started = Date.now();
    try {
      const list = await provider.listModels(ctx, config);
      out.reachable = list.status > 0;
      if (list.status === 401 || list.status === 403) return { ...out, code: 'AUTH' };
      if (list.models) {
        out.modelListed = true; out.models = list.models.slice(0, 100);
        out.modelFound = provider.hasModel(list.models, config.modelName);
      }
    } catch (e) {
      return { ...out, code: e instanceof LlmError ? e.code : 'CONNECT' };
    }
    if (out.modelFound === false) return { ...out, latencyMs: Date.now() - started, code: 'MODEL_NOT_FOUND' };
    if (probeIntent) {
      // Le routeur n'utilise pas d'outils : on vérifie qu'il produit un JSON de routage exploitable.
      try {
        const probe = await provider.chat({
          ctx, config, system: 'You are a router. Reply with ONE JSON object only.',
          messages: [{ role: 'user', content: 'Reply with {"specialist":"general","tools":[],"reasoning":"ok","confidence":1}' }],
          tools: [], maxTokens: ROUTER_MAX_TOKENS, signal: AbortSignal.timeout(config.timeoutMs),
        });
        out.reachable = true;
        out.jsonOutput = parseRoutingJson(probe.text)?.specialist === 'general';
        if (!out.jsonOutput) out.code = 'INTENT_INVALID_JSON';
      } catch (e) {
        out.code = e instanceof LlmError ? e.code : (e.name === 'TimeoutError' ? 'TIMEOUT' : 'CONNECT');
      }
      out.latencyMs = Date.now() - started;
      out.ok = out.reachable && out.jsonOutput === true && out.modelFound !== false;
      return out;
    }
    // Sonde de tool-calling : un seul outil factice, on attend un appel.
    try {
      const probe = await provider.chat({
        ctx, config, system: 'You are a connectivity probe. Always answer by calling the provided tool.',
        messages: [{ role: 'user', content: 'Call the tool "probe" with {"value":"ok"}.' }],
        tools: [{ name: 'probe', description: 'Connectivity probe', parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } }],
        maxTokens: 256, signal: AbortSignal.timeout(60_000),
      });
      out.reachable = true;
      out.toolCalling = probe.toolCalls.some((t) => t.name === 'probe');
      if (!out.toolCalling) out.code = 'TOOLS_NOT_USED';
    } catch (e) {
      const code = e instanceof LlmError ? e.code : (e.name === 'TimeoutError' ? 'TIMEOUT' : 'CONNECT');
      out.code = code;
      if (code === 'TOOLS_UNSUPPORTED') { out.reachable = true; out.toolCalling = false; }
      if (code === 'MODEL_NOT_FOUND') out.modelFound = false;
    }
    out.latencyMs = Date.now() - started;
    out.ok = out.reachable && out.toolCalling === true && out.modelFound !== false;
    return out;
  });
}
