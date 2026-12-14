import { generateReport, keyIndicators } from './engine.js';
import * as store from './store.js';
import { nextSlot } from './schedule.js';

const iid = (ctx) => String(ctx.instance.id ?? ctx.instance._id);
const MCP_ACTOR = { id: 'mcp', role: 'operator', allowedModules: '*' };

export async function listTemplates(_args, ctx) {
  return (await store.listTemplates(ctx, iid(ctx))).map((t) => ({
    id: t.id, name: t.name, category: t.category, favorite: !!t.favorite, sections: t.sections.length,
    schedule: t.schedule?.enabled ? { frequency: t.schedule.frequency, hour: t.schedule.hour, dayOfWeek: t.schedule.dayOfWeek, dayOfMonth: t.schedule.dayOfMonth, periodDays: t.schedule.periodDays, next: nextSlot(t.schedule)?.toISOString() ?? null } : null,
  }));
}

export async function listArchives({ templateId, limit = 10 }, ctx) {
  return (await store.listArchives(ctx, iid(ctx), { templateId, limit })).map((a) => ({
    archiveId: a.id, templateId: a.templateId, generatedAt: a.generatedAt, periodStart: a.periodStart, periodEnd: a.periodEnd, trigger: a.trigger, status: a.status, unavailableSections: a.failedSections?.length ?? 0,
  }));
}

export async function generate({ templateId, periodDays = 7, includeAiSummary = false, deliver = false }, ctx) {
  const tpl = deliver ? await store.getTemplate(ctx, iid(ctx), templateId) : null;
  const a = await generateReport(ctx, ctx.instance, { templateId, period: { periodDays }, includeAi: includeAiSummary, actor: MCP_ACTOR, trigger: 'mcp', delivery: tpl?.delivery ?? null });
  const full = await store.getArchive(ctx, iid(ctx), a.id);
  return { archiveId: a.id, status: a.status, generatedAt: a.generatedAt, unavailableSections: a.failedSections, aiSummary: !!full?.aiSummaryText, deliveries: (a.deliveries ?? []).map(({ kind, ok, code }) => ({ kind, ok, ...(code ? { code } : {}) })), keyIndicators: keyIndicators(full.templateSnapshot, full.resolvedData) };
}
