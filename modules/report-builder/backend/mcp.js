import { generateReport, keyIndicators } from './engine.js';
import * as store from './store.js';
import { nextSlot } from './schedule.js';
import { SECTION_TYPES, CATEGORIES, SEVERITIES } from './validate.js';
import { SOURCES } from './sources.js';
import { printArchive } from './delivery.js';
import { toTemplate, checkDeliveryIds, summarize, EXPORT_FORMATS } from './ai-template.js';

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

const fail = (code, where) => Object.assign(new Error(where ? `${code}: ${where}` : code), { code });

/** Aide à construire un schéma valide : blocs, sources déclaratives (colonnes/KPI), formats, connecteurs du hub (sans config). */
export async function getAvailableSources(_args, ctx) {
  const loaded = new Set((ctx.mcp?.listTools({ readOnly: true }) ?? []).map((t) => t.moduleId).filter(Boolean));
  const integrations = ctx.integrations ? (await ctx.integrations.list()).map(({ id, name, category, driver, isDefault }) => ({ id, name, category, driver, isDefault })) : [];
  return {
    sectionTypes: SECTION_TYPES, categories: CATEGORIES, alertSeverities: SEVERITIES.slice(1), timeRanges: ['24h', '7d', '30d'], exportFormats: EXPORT_FORMATS,
    deliverableFormats: ['pdf', 'html'], schedule: { frequency: ['daily', 'weekly', 'monthly'], dayOfWeek: '0 (dimanche) à 6', dayOfMonth: '1 à 28', hour: '0 à 23 (ou time "HH:00")' },
    sections: {
      'kpi-grid': 'config.items = 2 à 6 × { sourceId, kpi }', 'module-table': 'config = { sourceId, columns[], limit }', 'chart-block': 'config = { range: 24h|7d|30d, series[1..6]: { moduleId, instanceId, metricPath, label, unit, aggregation } } (voir custom_charts_get_catalog)',
      'alerts-digest': 'config = { modules[], minSeverity }', 'executive-summary': 'config = { markdown, ai }', 'text-notes': 'config = { markdown }',
    },
    sources: SOURCES.map((s) => ({ sourceId: s.id, moduleId: s.moduleId, available: loaded.has(s.moduleId), label: s.label.fr, columns: s.columns?.map((c) => c.key) ?? [], kpis: Object.keys(s.kpis ?? {}) })),
    integrations,
  };
}

/** Crée un modèle (validation stricte), puis génère immédiatement si demandé. Un échec de génération n'annule pas la création. */
export async function createTemplate(args, ctx) {
  if (ctx.license && !ctx.license.hasFeature('report-builder')) throw fail('LICENSE_FEATURE_REQUIRED');
  const t = toTemplate(args);
  if (t.value.delivery) checkDeliveryIds(t.value.delivery, ctx.integrations ? await ctx.integrations.list() : []);
  const saved = await store.saveTemplate(ctx, iid(ctx), t.value, { user: 'mcp' });
  ctx.events.emit('report-builder.updated', { ts: Date.now(), templateId: saved.id }, { instanceId: iid(ctx) });
  const out = { templateId: saved.id, summary: summarize(saved), warnings: t.warnings, workspaceHint: 'Ouvrir Report Studio pour consulter ou modifier le modèle.' };
  if (args.generateNow === true) {
    try {
      const a = await generateReport(ctx, ctx.instance, { templateId: saved.id, period: { periodDays: t.periodDays }, includeAi: false, actor: MCP_ACTOR, trigger: 'mcp', delivery: saved.delivery });
      out.generation = { ok: true, archiveId: a.id, status: a.status, unavailableSections: a.failedSections?.length ?? 0 };
    } catch (e) { out.generation = { ok: false, code: String(e?.code ?? 'FAILED').slice(0, 40) }; }
  }
  return out;
}

/** Imprime une archive (ou génère d'abord le modèle) sur une imprimante du module `printers`. Appelé par le Co-Pilote (validation humaine côté outil printers_print_report). */
export async function printArchiveTool({ archiveId, templateId, printerInstanceId, copies = 1, duplex = true, colorMode = 'auto', periodDays = 7, source = 'copilot' }, ctx) {
  if (!!archiveId === !!templateId) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
  let archive;
  if (archiveId) {
    archive = await store.getArchive(ctx, iid(ctx), archiveId);
    if (!archive) throw Object.assign(new Error('not_found'), { code: 'not_found' });
  } else {
    const g = await generateReport(ctx, ctx.instance, { templateId, period: { periodDays }, includeAi: false, actor: MCP_ACTOR, trigger: 'mcp' });
    archive = await store.getArchive(ctx, iid(ctx), g.id);
  }
  const r = await printArchive(ctx, ctx.instance, archive, { printerInstanceId, copies, duplex, colorMode }, { lang: archive.lang ?? 'fr', source: source === 'report' ? 'report' : 'copilot', actor: 'copilot' });
  await store.appendDelivery(ctx, iid(ctx), archive.id, r).catch(() => {});
  return { archiveId: archive.id, printerInstanceId, ok: r.ok, ...(r.ok ? {} : { code: r.code }) };
}
