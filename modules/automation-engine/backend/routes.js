import { randomBytes } from 'node:crypto';
import { validateRule } from './validate.js';
import { mergeMasked, seal, open, toPublic, sha256 } from './store.js';
import { BLUEPRINTS, blueprintMeta, placeholderUrl } from './blueprints.js';
import { checkArgs } from './actions.js';
import { nextRuns } from './cron.js';

const httpError = (statusCode, error, details) => Object.assign(new Error(error), { statusCode, details });
const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };
const newToken = () => randomBytes(32).toString('base64url');

/** Catalogue dynamique : événements déclarés + outils MCP (hors outils du moteur). */
export function buildCatalog(ctx, engine) {
  const tools = new Map(engine.toolsMap());
  const events = new Set(ctx.catalog.listEvents().map((e) => e.type));
  return { tools, events };
}

/** Contrôles propres à l'ACTIVATION : paramètres obligatoires des outils, URL non remplacées. */
export function enableProblems(rule, catalog) {
  const out = [];
  const visit = (steps, path) => steps.forEach((s, i) => {
    const p = `${path}[${i}]`;
    if (s.type === 'parallel') return visit(s.steps, `${p}.steps`);
    if (s.type === 'http_webhook' && placeholderUrl(s.url)) out.push(`${p}.url: placeholder`);
    if (s.type !== 'mcp_tool') return;
    const def = catalog.tools.get(s.toolName); if (!def) return;
    const templated = new Set(Object.entries(s.arguments ?? {}).filter(([, v]) => typeof v === 'string' && v.includes('{{')).map(([k]) => k));
    const args = Object.fromEntries(Object.entries(s.arguments ?? {}).filter(([k]) => !templated.has(k)));
    if (def.moduleId !== null) args.instanceId = 'x';
    const schema = { ...def.inputSchema, required: (def.inputSchema.required ?? []).filter((r) => !templated.has(r)) };
    for (const m of checkArgs(schema, args)) out.push(`${p}.arguments.${m}`);
  });
  visit(rule.actions, 'actions');
  return out;
}

/**
 * Valide, scelle et enregistre une règle (création si `prev` est null), puis rafraîchit le moteur. Partagé par les routes HTTP et les
 * outils MCP. Lève `invalid_rule` (400) avec les détails de validation ; les secrets sont chiffrés par `seal`.
 */
export async function persistRule(ctx, input, prev, by) {
  const { engine, store } = ctx;
  const catalog = buildCatalog(ctx, engine);
  const merged = mergeMasked(input, prev ? open(ctx, prev) : null);
  const { rule, errors } = validateRule(merged, catalog);
  if (rule.enabled) errors.push(...enableProblems(rule, catalog));
  if (errors.length) throw httpError(400, 'invalid_rule', errors.slice(0, 30));
  const _id = prev?._id ?? store.newId();
  const doc = { ...rule, _id, createdAt: prev?.createdAt ?? new Date(), createdBy: prev?.createdBy ?? by, updatedAt: new Date(), stats: prev?.stats ?? { runs: 0, lastRunAt: null, lastStatus: null, lastTriggeredAt: null }, ...(prev?.blueprintId ? { blueprintId: prev.blueprintId, confirmOnEnable: prev.confirmOnEnable === true } : {}) };
  let hookToken = null;
  if (doc.trigger.type === 'webhook') {
    if (prev?.trigger?.type === 'webhook') doc.trigger = { ...doc.trigger, tokenHash: prev.trigger.tokenHash, tokenHint: prev.trigger.tokenHint };
    else { hookToken = newToken(); doc.trigger = { ...doc.trigger, tokenHash: sha256(hookToken), tokenHint: hookToken.slice(-4) }; }
  }
  await store.saveRule(seal(ctx, doc));
  await engine.refresh(_id);
  return { ruleId: _id, name: doc.name, result: { rule: toPublic(await store.getRule(_id)), ...(hookToken ? { hookToken, hookPath: `/api/modules/${ctx.moduleId}/hooks/${hookToken}` } : {}) } };
}

export async function createRoutes(ctx, { engine, store }) {
  const { router } = ctx;
  // Erreurs de ce module : code court + détails de validation ; jamais de message interne pour les 5xx.
  router.setErrorHandler((err, _req, reply) => {
    const status = err.statusCode ?? (err.validation ? 400 : 500);
    if (status >= 500) { ctx.logger.error({ err: err.message }, 'Erreur de route'); return reply.code(500).send({ error: 'internal_error' }); }
    return reply.code(status).send({ error: err.validation ? 'invalid_request' : err.message, ...(err.details ? { details: err.details } : {}) });
  });
  const admin = { preHandler: router.requireRole('admin') };
  const operate = { preHandler: router.requireRole('admin', 'operator') };
  const audit = (kind, req, extra = {}) => ctx.events.emit('automation-engine.action', { kind, by: req.currentUser ? String(req.currentUser._id) : null, ...extra }, { persist: true });
  const changed = (ruleId, kind) => ctx.events.emit('automation-engine.rule-changed', { ruleId, kind }, {});

  async function save(req, input, prev) {
    const r = await persistRule(ctx, input, prev, String(req.currentUser?._id ?? ''));
    changed(r.ruleId, prev ? 'updated' : 'created');
    audit(prev ? 'rule-updated' : 'rule-created', req, { ruleId: r.ruleId, name: r.name });
    return r.result;
  }
  const getOr404 = async (id) => { const d = await store.getRule(id); if (!d) throw httpError(404, 'rule_not_found'); return d; };

  router.get('/catalog', async () => {
    const { tools } = buildCatalog(ctx, engine);
    const samples = engine.samples();
    return {
      events: ctx.catalog.listEvents().filter((e) => !e.type.startsWith('automation-engine.')).map((e) => ({ ...e, sample: samples[e.type] ?? null })),
      tools: [...tools.values()].map((t) => ({ name: t.name, moduleId: t.moduleId, description: t.description, inputSchema: t.inputSchema, readOnly: t.readOnly, destructive: t.destructive })),
    };
  });

  // Aperçu d'une planification : prochaines occurrences dans le fuseau du serveur (celui qui exécute réellement les règles).
  router.get('/cron/preview', { schema: { querystring: { type: 'object', required: ['cron'], properties: { cron: { type: 'string', maxLength: 100 }, count: { type: 'integer', minimum: 1, maximum: 10, default: 5 } } } } }, async (req) => {
    const next = nextRuns(req.query.cron, req.query.count ?? 5);
    if (!next) throw httpError(400, 'invalid_cron');
    return { cron: req.query.cron.trim(), next, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  });

  router.get('/rules', async () => {
    const list = (await store.listRules()).map(toPublic);
    return list.map((r) => ({ ...r, nextRunAt: engine.nextRunOf(r.id) ? new Date(engine.nextRunOf(r.id)).toISOString() : null }));
  });
  router.get('/rules/:id', { schema: { params: idParams } }, async (req) => toPublic(await getOr404(req.params.id)));
  router.post('/rules', { ...admin, bodyLimit: 262_144 }, async (req, reply) => reply.code(201).send(await save(req, req.body, null)));
  router.put('/rules/:id', { ...admin, schema: { params: idParams }, bodyLimit: 262_144 }, async (req) => save(req, req.body, await getOr404(req.params.id)));
  router.delete('/rules/:id', { ...admin, schema: { params: idParams } }, async (req) => {
    const d = await getOr404(req.params.id);
    await store.deleteRule(d._id); await engine.refresh(d._id); changed(d._id, 'deleted'); audit('rule-deleted', req, { ruleId: d._id, name: d.name });
    return { ok: true };
  });
  router.post('/rules/:id/rotate-token', { ...admin, schema: { params: idParams } }, async (req) => {
    const d = await getOr404(req.params.id);
    if (d.trigger.type !== 'webhook') throw httpError(409, 'not_a_webhook');
    const hookToken = newToken();
    await store.saveRule({ ...d, trigger: { ...d.trigger, tokenHash: sha256(hookToken), tokenHint: hookToken.slice(-4) }, updatedAt: new Date() });
    await engine.refresh(d._id); audit('token-rotated', req, { ruleId: d._id });
    return { hookToken, hookPath: `/api/modules/${ctx.moduleId}/hooks/${hookToken}` };
  });

  router.post('/rules/:id/toggle', { ...operate, schema: { params: idParams, body: { type: 'object', required: ['enabled'], properties: { enabled: { type: 'boolean' }, confirm: { type: 'boolean' } } } } }, async (req) => {
    const d = await getOr404(req.params.id);
    if (req.body.enabled) {
      if (d.confirmOnEnable && req.body.confirm !== true) throw httpError(409, 'confirmation_required');
      const catalog = buildCatalog(ctx, engine);
      const opened = open(ctx, d);
      const { errors } = validateRule({ ...opened, enabled: true }, catalog);
      errors.push(...enableProblems(opened, catalog));
      if (errors.length) throw httpError(422, 'rule_incomplete', errors.slice(0, 30));
    }
    await store.saveRule({ ...d, enabled: req.body.enabled, updatedAt: new Date() });
    await engine.refresh(d._id); changed(d._id, 'toggled'); audit('rule-toggled', req, { ruleId: d._id, enabled: req.body.enabled });
    return toPublic(await store.getRule(d._id));
  });

  const sourceFor = (rule, body) => {
    const tr = rule.trigger;
    const sample = tr.type === 'module_event' && !tr.eventType.endsWith('.*') ? engine.sample(tr.eventType) : null;
    return { type: 'manual', eventType: tr.type === 'module_event' ? tr.eventType : null, moduleId: body?.moduleId ?? sample?.moduleId ?? null, instanceId: body?.instanceId ?? null, severity: sample?.severity ?? null, payload: body?.payload ?? sample?.payload ?? {} };
  };
  const bodySchema = { type: 'object', additionalProperties: false, properties: { payload: { type: 'object' }, moduleId: { type: 'string', maxLength: 64 }, instanceId: { type: 'string', maxLength: 64 } } };
  router.post('/rules/:id/run', { ...operate, schema: { params: idParams, body: bodySchema } }, async (req, reply) => {
    const rule = engine.getRule((await getOr404(req.params.id))._id);
    if (!rule?.enabled) throw httpError(409, 'rule_disabled');
    audit('rule-run', req, { ruleId: rule._id });
    const r = await engine.launch(rule, sourceFor(rule, req.body), { manual: true });
    return reply.code(202).send({ runId: r.runId, ...(r.run ? { status: r.run.status } : { status: 'running' }) });
  });
  router.post('/rules/:id/dry-run', { ...operate, schema: { params: idParams, body: bodySchema } }, async (req) => {
    const rule = engine.getRule((await getOr404(req.params.id))._id);
    if (!rule) throw httpError(404, 'rule_not_found');
    const run = await engine.fire(rule, sourceFor(rule, req.body), { dryRun: true, manual: true });
    return run;
  });

  router.get('/runs', { schema: { querystring: { type: 'object', properties: { ruleId: { type: 'string', maxLength: 64 }, status: { type: 'string', maxLength: 32 }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } } } } }, async (req) => store.listRuns(req.query));
  router.get('/runs/:id', { schema: { params: idParams } }, async (req) => { const r = await store.getRun(req.params.id); if (!r) throw httpError(404, 'run_not_found'); return r; });
  router.post('/runs/:id/cancel', { ...operate, schema: { params: idParams } }, async (req) => { audit('run-cancel', req, { runId: req.params.id }); return { cancelled: engine.cancel(req.params.id) }; });

  router.get('/summary', async () => {
    const since = new Date(Date.now() - 86_400_000);
    const [rules, runs, last] = await Promise.all([store.listRules(), store.runsSince(since), store.listRuns({ limit: 20 })]);
    const real = runs.filter((r) => !r.dryRun && !String(r.status).startsWith('skipped') && r.status !== 'running');
    const lastRun = last.find((r) => !r.dryRun && !String(r.status).startsWith('skipped')) ?? null;
    return {
      activeRules: rules.filter((r) => r.enabled).length, totalRules: rules.length,
      runs24h: { success: real.filter((r) => r.status === 'success').length, partial: real.filter((r) => r.status === 'partial').length, failed: real.filter((r) => r.status === 'failed').length },
      lastRun: lastRun && { id: lastRun._id, ruleName: lastRun.ruleName, status: lastRun.status, startedAt: lastRun.startedAt },
      pinned: rules.filter((r) => r.pinned && r.enabled && r.trigger.type === 'manual').map((r) => ({ id: r._id, name: r.name, destructive: JSON.stringify(r.actions).includes('"mcp_tool"') })),
    };
  });

  // Sélecteur de rapports (action « produire un rapport ») : instances du module report-builder et leurs modèles, via le MCP interne.
  router.get('/report-templates', async (req) => {
    const allowed = req.currentUser?.role === 'admin' ? '*' : req.currentUser?.allowedModules ?? '*';
    if (allowed !== '*' && !(Array.isArray(allowed) && allowed.includes('report-builder'))) return [];
    const call = async (name, args, modules) => {
      const r = await ctx.mcp.callTool(name, args, { actor: 'engine', modules, readOnly: true });
      if (!r?.found || r.isError) return null;
      try { return typeof r.value === 'string' ? JSON.parse(r.value) : r.value; } catch { return null; }
    };
    const list = await call('ologicos_list_instances', { moduleId: 'report-builder' }, ['*']);
    const insts = (Array.isArray(list) ? list : list?.instances ?? []).filter((i) => i.enabled !== false);
    return Promise.all(insts.map(async (i) => {
      const instanceId = String(i.instanceId ?? i.id);
      const txt = (v) => (v && typeof v === 'object' ? String(v.fr ?? v.en ?? Object.values(v)[0] ?? '') : String(v ?? ''));
      const t = await call('report_builder_list_templates', { instanceId }, ['report-builder']);
      return { instanceId, name: txt(i.name), templates: (Array.isArray(t) ? t : t?.templates ?? []).map((x) => ({ id: x.id, name: txt(x.name) })) };
    }));
  });

  router.get('/blueprints', async () => blueprintMeta());
  router.post('/blueprints/:id/clone', { ...admin, schema: { params: idParams, body: { type: 'object', additionalProperties: false, properties: { lang: { enum: ['fr', 'en'] } } } } }, async (req, reply) => {
    const bp = BLUEPRINTS.find((b) => b.id === req.params.id);
    if (!bp) throw httpError(404, 'blueprint_not_found');
    const input = { ...bp.build(req.body?.lang ?? 'fr'), enabled: false };
    const catalog = buildCatalog(ctx, engine);
    const { rule, errors } = validateRule(input, catalog);
    if (errors.length) throw httpError(500, 'blueprint_invalid', errors);
    const _id = store.newId();
    const doc = { ...rule, _id, blueprintId: bp.id, confirmOnEnable: bp.confirmOnEnable, createdAt: new Date(), createdBy: String(req.currentUser?._id ?? ''), updatedAt: new Date(), stats: { runs: 0, lastRunAt: null, lastStatus: null, lastTriggeredAt: null } };
    if (doc.trigger.type === 'webhook') { /* aucun blueprint webhook */ }
    await store.saveRule(seal(ctx, doc)); await engine.refresh(_id); changed(_id, 'created'); audit('blueprint-cloned', req, { ruleId: _id, blueprintId: bp.id });
    return reply.code(201).send({ rule: toPublic(await store.getRule(_id)), needs: bp.needs });
  });

  // Webhook entrant : route PUBLIQUE déclarée au manifeste (`publicRoutes`), authentifiée par le jeton du chemin.
  router.post('/hooks/:hookToken', {
    bodyLimit: 65_536, logLevel: 'silent',
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { params: { type: 'object', required: ['hookToken'], properties: { hookToken: { type: 'string', minLength: 20, maxLength: 80, pattern: '^[A-Za-z0-9_-]+$' } } } },
  }, async (req, reply) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : { value: req.body ?? null };
    const r = await engine.trigger(req.params.hookToken, body);
    if (!r) return reply.code(404).send({ error: 'not_found' });
    return reply.code(202).send({ accepted: true });
  });
}
