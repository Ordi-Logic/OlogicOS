import { toPublic, open } from './store.js';
import { validateRule } from './validate.js';
import { buildCatalog, enableProblems } from './routes.js';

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
