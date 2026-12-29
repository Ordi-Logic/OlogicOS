import { randomUUID } from 'node:crypto';
import { providerOf, LlmError } from './providers/index.js';
import { buildCatalog, scopeOf } from './tools.js';
import * as S from './store.js';
import { validateMessage, validateBaseUrl, normalizeConfig, validateRouterSettings, ROUTER_KEYS, langOf, stringList, ID, TOOL_NAME } from './validate.js';
import { loadConfig } from './config.js';
import { RECIPES, RECIPE_ID, CUSTOM_PREFIX, MAX_CUSTOM_RECIPES, validateCustomRecipe } from './recipes.js';
import { redactDeep, boundedJson, MASK } from './redact.js';
import { validateSpecialist, publicSpecialist, SPECIALIST_IDS, MAX_SPECIALISTS, SPECIALIST_ID } from './specialists.js';
import { parseRoutingJson, ROUTER_MAX_TOKENS, DEFAULT_ROUTER_PROMPT } from './router.js';
import { runAgent } from './agent.js';
import { validateCase, scoreCase, MAX_CASES_EVAL } from './eval.js';
import { readMetrics } from './metrics.js';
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
    const config = await loadConfig(ctx, inst.config);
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

  router.get('/approvals/:approvalId', { schema: { params: idParams('approvalId') } }, async (req) => {
    const user = userOf(req);
    const p = approvals.lookup(req.params.approvalId);
    if (!p || (p.userId !== user.id && user.role !== 'admin')) throw httpError(404, 'not_found');
    return { conversationId: p.conversationId };
  });
  // Boutons d'une notification (route publique du manifeste) : le jeton à usage unique tient lieu d'identification.
  router.post('/actions/:ref', {
    logLevel: 'silent', bodyLimit: 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { params: idParams('ref'), body: { type: 'object', required: ['token', 'action'], additionalProperties: false, properties: { token: str(128), action: { enum: ['approve', 'reject'] } } } },
  }, async (req) => {
    const decision = req.body.action === 'approve' ? 'approved' : 'rejected';
    if (!await approvals.decideByToken(req.params.ref, req.body.token, decision)) throw httpError(404, 'not_found');
    return { ok: true, decision };
  });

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

  // Recettes (intégrées + manifestes) et catégories de modules : alimentent les sélecteurs de l'onglet Spécialistes (lecture seule, rien de secret).
  router.get('/recipes', async (req) => {
    const scope = { ...scopeOf(userOf(req)), readOnly: true };
    const [rec, mods] = await Promise.all([
      ctx.mcp.callTool('core_list_recipes', {}, scope).catch(() => ({ isError: true })),
      ctx.mcp.callTool('ologicos_list_modules', {}, scope).catch(() => ({ isError: true })),
    ]);
    const cut = (v, n) => String(v ?? '').slice(0, n);
    const strs = (a, n, m) => (Array.isArray(a) ? a : []).filter((x) => typeof x === 'string').slice(0, n).map((x) => cut(x, m));
    const recipes = [
      ...Object.values(RECIPES).map((r) => ({ id: r.id, moduleId: null, category: null, builtin: true, description: cut(r.description, 300), triggers: strs(r.triggers, 20, 80), tools: strs(r.tools, 30, 64), steps: String(r.steps).split('\n').slice(1).map((x) => cut(x.replace(/^\d+\.\s*/, ''), 300)) })),
      ...((rec.isError ? [] : rec.value ?? []).filter((r) => r && typeof r.id === 'string' && !RECIPES[r.id]).map((r) => ({
        id: cut(r.id, 100), moduleId: r.moduleId ?? null, category: r.category ?? null, builtin: false, description: cut(r.description, 300),
        triggers: strs(r.triggers, 20, 80), tools: strs(r.tools, 30, 64), steps: strs(r.steps, 20, 300) }))),
    ];
    // Recettes personnalisées (admin) : lecture seule ici, `enabled` pour griser les désactivées ; l'édition passe par /recipes/custom.
    for (const c of await S.getCustomRecipes(ctx)) {
      recipes.push({ id: `${CUSTOM_PREFIX}${c.id}`, moduleId: null, category: null, builtin: false, custom: true, enabled: c.enabled !== false, description: cut(c.description, 300), triggers: strs(c.triggers, 20, 80), tools: strs(c.tools, 30, 64), steps: strs(c.steps, 20, 300) });
    }
    const loaded = (mods.isError ? [] : mods.value ?? []).filter((m) => m.status === 'loaded');
    return {
      recipes,
      modules: loaded.map((m) => ({ id: m.id, category: m.category ?? null })),
      categories: [...new Set(loaded.map((m) => m.category).filter(Boolean))].sort(),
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

  // ── Spécialistes (défauts intégrés + personnalisés) : lecture tous rôles (sans prompt ni modèle) ; édition réservée à l'admin ─────────
  router.get('/specialists', async (req) => {
    const full = userOf(req).role === 'admin';
    return { specialists: (await S.getSpecialists(ctx)).map((x) => publicSpecialist(x, { full })), max: MAX_SPECIALISTS };
  });
  const usedBy = async (id) => (await S.listWorkflows(ctx)).filter((d) => d.workflow?.nodes?.some((n) => n.params?.specialistId === id || n.params?.cases?.some((c) => c.value === id))).map((d) => d.workflow.id);
  const specParams = { type: 'object', required: ['id'], properties: { id: str(32) } };
  router.post('/specialists/reset', admin, async () => { await S.resetSpecialists(ctx); return { ok: true }; });
  router.put('/specialists/:id', { schema: { params: specParams, body: { type: 'object' } }, ...admin }, async (req) => {
    const id = req.params.id; const builtin = SPECIALIST_IDS.includes(id);
    const v = validateSpecialist(id, req.body, { builtin });
    if (v.error) throw httpError(400, v.error);
    const all = await S.getSpecialists(ctx);
    if (!builtin && !all.some((x) => x.id === id) && all.length >= MAX_SPECIALISTS) throw httpError(400, 'too_many_specialists');
    await S.putSpecialist(ctx, v.specialist);
    return { ok: true, specialist: publicSpecialist((await S.getSpecialists(ctx)).find((x) => x.id === id), { full: true }) };
  });
  router.delete('/specialists/:id', { schema: { params: specParams }, ...admin }, async (req) => {
    const id = req.params.id;
    if (SPECIALIST_IDS.includes(id)) throw httpError(400, 'builtin_readonly');
    if (!SPECIALIST_ID.test(id) || !(await S.getSpecialists(ctx)).some((x) => x.id === id)) throw httpError(404, 'specialist_not_found');
    const used = await usedBy(id);
    if (used.length) throw Object.assign(httpError(409, 'specialist_in_use'), { workflows: used });
    await S.removeSpecialist(ctx, id);
    return { ok: true };
  });
  router.post('/specialists/:id/reset', { schema: { params: specParams }, ...admin }, async (req) => {
    if (!SPECIALIST_IDS.includes(req.params.id)) throw httpError(400, 'not_builtin');
    await S.resetSpecialists(ctx, req.params.id);
    return { ok: true };
  });

  // ── Recettes personnalisées (admin) : id de stockage = slug, id exposé = `custom.<slug>`. Jamais persistantes, jamais de secret. ──────────
  const recipeParams = { type: 'object', required: ['id'], properties: { id: str(40) } };
  const recipeUsedBy = async (slug) => (await S.listWorkflows(ctx)).filter((d) => d.workflow?.nodes?.some((n) => n.params?.field === 'recipe'
    && (n.params.value === `${CUSTOM_PREFIX}${slug}` || n.params.cases?.some((c) => c.value === `${CUSTOM_PREFIX}${slug}`)))).map((d) => d.workflow.id);
  router.get('/recipes/custom', admin, async () => ({ recipes: await S.getCustomRecipes(ctx), max: MAX_CUSTOM_RECIPES }));
  router.put('/recipes/custom/:id', { schema: { params: recipeParams, body: { type: 'object' } }, ...admin }, async (req) => {
    const v = validateCustomRecipe(req.params.id, req.body);
    if (v.error) throw httpError(400, v.error);
    const all = await S.getCustomRecipes(ctx);
    if (!all.some((r) => r.id === v.recipe.id) && all.length >= MAX_CUSTOM_RECIPES) throw httpError(400, 'too_many_recipes');
    await S.putCustomRecipe(ctx, v.recipe);
    const user = userOf(req);
    try { ctx.events.emit('ologicos-copilot.recipe-saved', { recipeId: `${CUSTOM_PREFIX}${v.recipe.id}`, userId: user.id, stepCount: v.recipe.steps.length }, { instanceId: null, severity: 'info', persist: true }); } catch { /* l'audit ne doit pas bloquer */ }
    return { ok: true, recipe: v.recipe };
  });
  router.delete('/recipes/custom/:id', { schema: { params: recipeParams }, ...admin }, async (req) => {
    const id = req.params.id;
    if (!RECIPE_ID.test(id) || !(await S.getCustomRecipes(ctx)).some((r) => r.id === id)) throw httpError(404, 'recipe_not_found');
    const used = await recipeUsedBy(id);
    if (used.length) throw Object.assign(httpError(409, 'recipe_in_use'), { workflows: used });
    await S.removeCustomRecipe(ctx, id);
    return { ok: true };
  });

  // ── Routeur d'intention (réglages globaux du module, admin). Sans réglage enregistré, ceux de l'instance (anciens champs) restent actifs. ──────
  router.get('/router', { schema: { querystring: { type: 'object', properties: { instanceId: str(64) } } }, ...admin }, async (req) => {
    let cfg = await S.getRouterSettings(ctx); let custom = !!cfg;
    if (!cfg && req.query.instanceId) { // migration : valeurs actuelles de l'instance
      const inst = await getInstance(req.query.instanceId);
      cfg = Object.fromEntries(ROUTER_KEYS.filter((k) => inst.config?.[k] !== undefined).map((k) => [k, inst.config[k]]));
    }
    const c = { routingEnabled: true, routingMinConfidence: 0.3, intentSameAsMain: true, intentProviderType: 'ollama', intentBaseUrl: '', intentModelName: '', intentTemperature: 0, intentTimeoutSec: 30, routerPrompt: '', ...(cfg ?? {}) };
    return { config: { ...c, intentApiKey: c.intentApiKey ? MASK : '' }, custom, defaultPrompt: DEFAULT_ROUTER_PROMPT };
  });
  router.put('/router', { schema: { body: { type: 'object' } }, ...admin }, async (req) => {
    const v = validateRouterSettings(req.body);
    if (v.error) throw httpError(400, v.error);
    await S.setRouterSettings(ctx, v.config);
    return { ok: true };
  });
  router.post('/router/reset', admin, async () => { await S.resetRouterSettings(ctx); return { ok: true }; });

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
      ctx, instance: inst, config: await loadConfig(ctx, inst.config), userText: req.body.message.trim(), language: langOf(req.body.language),
      actor: user, mode: modeOf(user), signal: AbortSignal.timeout(130_000), planOnly: true, workflowOverride: v.workflow,
    });
    return { ...r, durationMs: Date.now() - started, path: r.steps.find((s) => s.step === 'intent')?.workflow?.path ?? [] };
  });
  // ── Banc d'évaluation du routage et métriques de qualité (admin) ─────────────────────────────────
  router.get('/eval/cases', admin, async () => ({ cases: await S.getEvalCases(ctx), max: MAX_CASES_EVAL }));
  router.put('/eval/cases/:caseId', { schema: { params: idParams('caseId'), body: { type: 'object' } }, ...admin }, async (req) => {
    const v = validateCase(req.params.caseId, req.body);
    if (v.error) throw httpError(400, v.error);
    const all = await S.getEvalCases(ctx);
    const known = all.some((c) => c.id === v.evalCase.id);
    if (!known && all.length >= MAX_CASES_EVAL) throw httpError(400, 'too_many_cases');
    await S.setEvalCases(ctx, known ? all.map((c) => (c.id === v.evalCase.id ? v.evalCase : c)) : [...all, v.evalCase]);
    return { ok: true, case: v.evalCase };
  });
  router.delete('/eval/cases/:caseId', { schema: { params: idParams('caseId') }, ...admin }, async (req) => {
    const all = await S.getEvalCases(ctx);
    if (!all.some((c) => c.id === req.params.caseId)) throw httpError(404, 'not_found');
    await S.setEvalCases(ctx, all.filter((c) => c.id !== req.params.caseId));
    return { ok: true };
  });
  // Un appel au routeur par cas actif, en série ; ni modèle principal ni outil modificateur.
  router.post('/eval/run', {
    preHandler: [admin.preHandler, needs('ai-copilot')],
    schema: { body: { type: 'object', required: ['instanceId'], additionalProperties: false, properties: { instanceId: str(64), workflowId: str(64), language: { enum: ['fr', 'en'] } } } },
  }, async (req) => {
    const inst = await getInstance(req.body.instanceId);
    const user = userOf(req);
    const cases = (await S.getEvalCases(ctx)).filter((c) => c.enabled);
    const config = await loadConfig(ctx, inst.config);
    const listed = await ctx.mcp.callTool('ologicos_list_instances', {}, { ...scopeOf(user), readOnly: true });
    const instances = listed.isError ? [] : listed.value ?? [];
    const results = [];
    const deadline = AbortSignal.timeout(280_000);
    for (const c of cases) {
      if (deadline.aborted) break;
      try {
        const r = await runAgent({
          ctx, instance: inst, config: req.body.workflowId ? { ...config, workflowId: req.body.workflowId } : config, userText: c.message,
          language: langOf(req.body.language), actor: user, mode: modeOf(user), signal: deadline, planOnly: true,
        });
        results.push(scoreCase(c, r, instances));
      } catch {
        results.push({ id: c.id, ok: false, failures: [{ check: 'routing', got: 'error' }] });
      }
    }
    const passed = results.filter((r) => r.ok).length;
    return { total: cases.length, run: results.length, passed, results };
  });
  router.get('/metrics', admin, async () => readMetrics(ctx));

  // « Mauvaise réponse » : la dernière demande de la conversation devient un cas DÉSACTIVÉ, à relire par un administrateur.
  router.post('/conversations/:id/flag', { schema: { params: convParams } }, async (req) => {
    const c = await owned(req);
    const last = [...(c.messages ?? [])].reverse().find((m) => m.role === 'user' && !m.origin);
    const all = await S.getEvalCases(ctx);
    if (!last) throw httpError(400, 'invalid_case');
    if (all.some((x) => x.message === last.content.slice(0, 2000))) return { ok: true, duplicate: true };
    if (all.length >= MAX_CASES_EVAL) throw httpError(400, 'too_many_cases');
    const v = validateCase(randomUUID(), { message: last.content.slice(0, 2000), enabled: false });
    if (v.error) throw httpError(400, v.error);
    await S.setEvalCases(ctx, [...all, v.evalCase]);
    return { ok: true };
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
    // Test du routeur : le modèle principal vient de l'instance, le profil du routeur du formulaire (clé réutilisée si l'URL est inchangée).
    const routerOnly = req.body.target === 'intent' && stored && !input.baseUrl;
    const saved = routerOnly ? await S.getRouterSettings(ctx) : null;
    const merged = routerOnly ? { ...stored.config, ...Object.fromEntries(ROUTER_KEYS.filter((k) => input[k] !== undefined).map((k) => [k, input[k]])) } : input;
    const normalized = normalizeConfig({
      ...merged, apiKey: routerOnly ? stored.config.apiKey : reuse ? stored.config.apiKey : (input.apiKey === MASK ? undefined : input.apiKey),
      intentApiKey: input.intentApiKey && input.intentApiKey !== MASK ? input.intentApiKey
        : (saved?.intentApiKey && saved.intentBaseUrl === input.intentBaseUrl ? saved.intentApiKey
          : (stored && stored.config?.intentBaseUrl === input.intentBaseUrl ? stored.config.intentApiKey : undefined)),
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
    if (config.contextWindow && config.contextWindow < 8192) out.warnings.push('small_context');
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
