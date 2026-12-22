import { toPublic, open } from './store.js';
import { validateRule } from './validate.js';
import { buildCatalog, enableProblems, persistRule } from './routes.js';
import { nextRuns } from './cron.js';
import { CATEGORIES } from './validate.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.statusCode ? String(e.message) : (e.code ?? 'error')); } };
const summarizeRule = (r, engine) => ({
  id: r.id, name: r.name, enabled: r.enabled, category: r.category, trigger: r.trigger.type === 'webhook' ? { type: 'webhook', tokenHint: r.trigger.tokenHint } : r.trigger,
  targets: [...new Set(JSON.stringify(r.actions).match(/"toolName":"([a-z0-9_]+)"/g)?.map((m) => m.slice(12, -1)) ?? [])],
  stats: r.stats, cooldownSec: r.cooldownSec, maxExecutionsPerHour: r.maxExecutionsPerHour,
  nextRunAt: engine.nextRunOf(r.id) ? new Date(engine.nextRunOf(r.id)).toISOString() : null,
});
const summarizeRun = (r) => ({
  id: r._id, ruleId: r.ruleId, ruleName: r.ruleName, status: r.status, dryRun: r.dryRun, startedAt: r.startedAt, durationMs: r.durationMs ?? null,
  steps: (r.steps ?? []).map((s) => ({ stepId: s.stepId, status: s.status, durationMs: s.durationMs ?? null, error: s.error ?? null })),
});

export const listRules = (_args, ctx) => guard(async () => (await ctx.store.listRules()).map(toPublic).map((r) => summarizeRule(r, ctx.engine)));

export const getRecentRuns = (args, ctx) => guard(async () => {
  const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 50);
  return (await ctx.store.listRuns({ ruleId: args.ruleId, status: args.status, limit })).map(summarizeRun);
});

export const toggleRule = (args, ctx) => guard(async () => {
  const d = await ctx.store.getRule(args.ruleId);
  if (!d) throw new Error('rule_not_found');
  if (args.enabled && d.confirmOnEnable) throw new Error('confirmation_required: activation depuis l\'interface uniquement');
  if (args.enabled) {
    const catalog = buildCatalog(ctx, ctx.engine);
    const opened = open(ctx, d);
    const errors = [...validateRule({ ...opened, enabled: true }, catalog).errors, ...enableProblems(opened, catalog)];
    if (errors.length) throw new Error(`rule_incomplete: ${errors.slice(0, 3).join('; ')}`);
  }
  await ctx.store.saveRule({ ...d, enabled: args.enabled === true, updatedAt: new Date() });
  await ctx.engine.refresh(d._id);
  return { ruleId: d._id, enabled: args.enabled === true };
});

export const triggerRule = (args, ctx) => guard(async () => {
  const rule = ctx.engine.getRule(args.ruleId);
  if (!rule) throw new Error('rule_not_found');
  const source = { type: 'manual', eventType: rule.trigger.eventType ?? null, payload: args.payload ?? ctx.engine.sample(rule.trigger.eventType ?? '')?.payload ?? {} };
  if (args.dryRun === true) return summarizeRun(await ctx.engine.fire(rule, source, { dryRun: true, manual: true }));
  if (!rule.enabled) throw new Error('rule_disabled');
  const r = await ctx.engine.launch(rule, source, { manual: true });
  return { runId: r.runId, status: r.run?.status ?? 'running' };
});

// ── Programmation d'automatisations par l'IA ───────────────────────────────────────────────────────────────────
const audit = (ctx, kind, extra) => ctx.events.emit('automation-engine.action', { kind, by: 'mcp', ...extra }, { persist: true });
const changed = (ctx, ruleId, kind) => ctx.events.emit('automation-engine.rule-changed', { ruleId, kind }, {});

/** Événements et outils utilisables dans une règle (pour ne rien inventer) ; filtre texte facultatif. */
export const getCatalog = (args, ctx) => guard(async () => {
  const q = String(args.query ?? '').trim().toLowerCase();
  const limit = Math.min(Math.max(Number(args.limit) || 40, 1), 100);
  const { tools, events } = buildCatalog(ctx, ctx.engine);
  const hit = (...xs) => !q || xs.some((x) => String(x ?? '').toLowerCase().includes(q));
  const toolList = [...tools.values()].filter((t) => !t.name.startsWith('automation_engine_') && hit(t.name, t.moduleId, t.description));
  const eventList = [...events].filter((e) => !e.startsWith('automation-engine.') && hit(e));
  return {
    actionTypes: ['mcp_tool', 'delay', 'notification', 'notify', 'send_email', 'store_file', 'http_webhook', 'generate_report', 'parallel'],
    triggerTypes: ['module_event', 'schedule', 'manual'], categories: CATEGORIES,
    events: eventList.slice(0, limit), eventsTruncated: eventList.length > limit,
    tools: toolList.slice(0, limit).map((t) => ({ name: t.name, moduleId: t.moduleId, readOnly: t.readOnly === true, destructive: t.destructive === true, description: String(t.description ?? '').slice(0, 160), required: t.inputSchema?.required ?? [] })),
    toolsTruncated: toolList.length > limit,
  };
});

export const getRule = (args, ctx) => guard(async () => {
  const d = await ctx.store.getRule(args.ruleId);
  if (!d) throw new Error('rule_not_found');
  return toPublic(d);
});

/** Prochaines occurrences d'une expression cron (fuseau du serveur) : à utiliser avant d'enregistrer une planification. */
export const previewSchedule = (args, ctx) => guard(async () => { // eslint-disable-line no-unused-vars
  const next = nextRuns(args.cron, Math.min(Math.max(Number(args.count) || 5, 1), 10));
  if (!next) throw new Error('invalid_cron');
  return { cron: String(args.cron).trim(), next, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
});

/** Crée (sans ruleId) ou remplace (avec ruleId) une règle. Désactivée par défaut ; webhook refusé (le jeton secret ne transite pas par l'IA). */
export const saveRule = (args, ctx) => guard(async () => {
  const input = { ...(args.rule ?? {}) };
  if (input.trigger?.type === 'webhook') throw new Error('webhook_not_allowed: créer le déclencheur webhook depuis l\'interface (le jeton reste secret)');
  input.enabled = input.enabled === true;
  const prev = args.ruleId ? await ctx.store.getRule(args.ruleId) : null;
  if (args.ruleId && !prev) throw new Error('rule_not_found');
  if (prev?.trigger?.type === 'webhook') throw new Error('webhook_not_allowed: règle à déclencheur webhook modifiable depuis l\'interface uniquement');
  try {
    const r = await persistRule(ctx, input, prev, 'mcp');
    changed(ctx, r.ruleId, prev ? 'updated' : 'created');
    audit(ctx, prev ? 'rule-updated' : 'rule-created', { ruleId: r.ruleId, name: r.name });
    return { ruleId: r.ruleId, created: !prev, enabled: r.result.rule.enabled === true, nextRunAt: ctx.engine.nextRunOf(r.ruleId) ? new Date(ctx.engine.nextRunOf(r.ruleId)).toISOString() : null };
  } catch (e) {
    if (e.message === 'invalid_rule') throw new Error(`invalid_rule: ${(e.details ?? []).slice(0, 10).join('; ')}`);
    throw e;
  }
});

export const deleteRule = (args, ctx) => guard(async () => {
  const d = await ctx.store.getRule(args.ruleId);
  if (!d) throw new Error('rule_not_found');
  await ctx.store.deleteRule(d._id); await ctx.engine.refresh(d._id);
  changed(ctx, d._id, 'deleted'); audit(ctx, 'rule-deleted', { ruleId: d._id, name: d.name });
  return { ruleId: d._id, deleted: true };
});
