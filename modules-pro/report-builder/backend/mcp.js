import { generateReport, keyIndicators, callRO, DB_BLOCK_TIMEOUT_MS } from './engine.js';
import { databaseModulesOf } from './access.js';
import * as store from './store.js';
import { nextSlot } from './schedule.js';
import { SECTION_TYPES, CATEGORIES, SEVERITIES, DB_MODULES } from './validate.js';
import { SOURCES } from './sources.js';
import { printArchive } from './delivery.js';
import { toTemplate, checkDeliveryIds, summarize, EXPORT_FORMATS } from './ai-template.js';

const iid = (ctx) => String(ctx.instance.id ?? ctx.instance._id);
/** L'acteur hérite de la portée du principal MCP (clé API, utilisateur du Co-Pilote) : un rapport ne lit jamais plus que son appelant. */
const allowedOf = (ctx) => (!ctx.principal || ctx.principal.modules.includes('*') ? '*' : ctx.principal.modules);
const actorOf = (ctx) => ({ id: 'mcp', role: 'operator', allowedModules: allowedOf(ctx) });
const canReadAll = (ctx, modules) => { const a = allowedOf(ctx); return a === '*' || (modules ?? []).every((m) => a.includes(m)); };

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
  // Livrer (courriel, stockage) un rapport de base de données exige de pouvoir lire chacune de ses bases.
  if (tpl && !canReadAll(ctx, databaseModulesOf(tpl))) throw fail('FORBIDDEN');
  const a = await generateReport(ctx, ctx.instance, { templateId, period: { periodDays }, includeAi: includeAiSummary, actor: actorOf(ctx), trigger: 'mcp', delivery: tpl?.delivery ?? null });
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
      database_query_report: {
        description: 'Tabular report from a PostgreSQL, MySQL/MariaDB, SQL Server or MongoDB instance (read-only). Discover instances, databases, tables/collections and fields with report_builder_list_database_schemas first.',
        config: {
          source: '{ moduleId: postgres-manager|mysql-manager|sqlserver-manager|oracle-manager|mongodb-manager, instanceId, database }',
          query: [
            'SQL visual: { mode: "table", schema (not for MySQL), name, whereFilters?: [{ field, op: eq|ne|gt|gte|lt|lte|contains|isNull|notNull, value }], periodField? }',
            'SQL custom: { mode: "sql", sql: "SELECT … | WITH …" }',
            'MongoDB find: { mode: "find", collection, filterJson?: {}, periodField? }',
            'MongoDB aggregate: { mode: "aggregate", collection, aggregationPipeline: [] } ($out and $merge are refused)',
          ],
          columns: '1 to 40 × { field, label?, format?: text|number|currency|date|datetime|boolean|badge, currency?: "CAD", align?: left|center|right, width?: 0.5–10 }. Nested MongoDB fields use dot notation: client.ville',
          groupBy: '0 to 3 nested levels × { field, label?, sortDirection?: asc|desc, sortByAggregation?: { index, direction: asc|desc }, pageBreakBetweenGroups? }. sortByAggregation orders groups by the subtotal aggregations[index]',
          aggregations: '0 to 10 × { field, operation: count|sum|avg|min|max, label? } (count accepts field "*")',
          sortBy: '0 to 5 × { field, direction: asc|desc, nullsLast? }, applied inside each group',
          summaryOnly: 'true = only the aggregated table per group (needs groupBy)',
          maxRows: '1 to 10000, default 5000',
          periodField: 'date column limiting rows to the report period (timeRange 30d = monthly report); without it all rows are read',
        },
      },
    },
    sources: SOURCES.map((s) => ({ sourceId: s.id, moduleId: s.moduleId, available: loaded.has(s.moduleId), label: s.label.fr, columns: s.columns?.map((c) => c.key) ?? [], kpis: Object.keys(s.kpis ?? {}) })),
    integrations,
  };
}

/**
 * Découverte des bases pour construire une section `database_query_report`, niveau par niveau :
 * sans argument → instances ; + moduleId/instanceId → bases ; + database → tables/vues/collections ; + name → champs.
 * Structure uniquement, jamais de lignes.
 */
export async function listDatabaseSchemas({ moduleId, instanceId, database, schema, name }, ctx) {
  const allowed = allowedOf(ctx);
  const modules = Object.keys(DB_MODULES).filter((m) => allowed === '*' || allowed.includes(m));
  if (!moduleId && !instanceId) {
    const lists = await Promise.all(modules.map(async (m) => {
      try {
        const v = await callRO(ctx, 'ologicos_list_instances', { moduleId: m }, { modules: ['*'], actor: 'mcp' });
        return (Array.isArray(v) ? v : v?.instances ?? []).filter((x) => x.enabled !== false)
          .map((x) => ({ moduleId: m, engine: DB_MODULES[m].engine, queryModes: DB_MODULES[m].modes, instanceId: String(x.instanceId ?? x.id), name: x.name }));
      } catch { return []; }
    }));
    return { instances: lists.flat(), next: 'Call again with moduleId + instanceId to list databases.' };
  }
  if (!moduleId || !instanceId) throw fail('invalid_input', 'moduleId and instanceId go together');
  if (!modules.includes(moduleId)) throw fail('FORBIDDEN');
  if ((schema || name) && !database) throw fail('invalid_input', 'database');
  const args = { instanceId, ...(database ? { database } : {}), ...(schema ? { schema } : {}), ...(name ? { name } : {}) };
  try {
    return await callRO(ctx, `${DB_MODULES[moduleId].tool}_report_introspect`, args, { modules: [moduleId], actor: 'mcp', internal: true, timeoutMs: DB_BLOCK_TIMEOUT_MS });
  } catch (e) { throw fail(e.reason ?? e.code ?? 'FAILED'); }
}

/** Crée un modèle (validation stricte), puis génère immédiatement si demandé. Un échec de génération n'annule pas la création. */
export async function createTemplate(args, ctx) {
  if (ctx.license && !ctx.license.hasFeature('report-builder')) throw fail('LICENSE_FEATURE_REQUIRED');
  let t;
  // `where` désigne le champ fautif : sans lui, le modèle de langage ne pourrait pas corriger sa proposition.
  try { t = toTemplate(args); } catch (e) { if (e.where) e.message = `${e.code}: ${e.where}`; throw e; }
  // Un modèle est ensuite exécuté par le planificateur avec tous les droits : le créateur doit pouvoir lire chaque base référencée.
  if (!canReadAll(ctx, databaseModulesOf(t.value))) throw fail('FORBIDDEN');
  if (t.value.delivery) checkDeliveryIds(t.value.delivery, ctx.integrations ? await ctx.integrations.list() : []);
  const saved = await store.saveTemplate(ctx, iid(ctx), t.value, { user: 'mcp' });
  ctx.events.emit('report-builder.updated', { ts: Date.now(), templateId: saved.id }, { instanceId: iid(ctx) });
  const out = { templateId: saved.id, summary: summarize(saved), warnings: t.warnings, workspaceHint: 'Ouvrir Report Studio pour consulter ou modifier le modèle.' };
  if (args.generateNow === true) {
    try {
      const a = await generateReport(ctx, ctx.instance, { templateId: saved.id, period: { periodDays: t.periodDays }, includeAi: false, actor: actorOf(ctx), trigger: 'mcp', delivery: saved.delivery });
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
    if (!archive || !canReadAll(ctx, archive.modulesUsed)) throw Object.assign(new Error('not_found'), { code: 'not_found' });
  } else {
    const g = await generateReport(ctx, ctx.instance, { templateId, period: { periodDays }, includeAi: false, actor: actorOf(ctx), trigger: 'mcp' });
    archive = await store.getArchive(ctx, iid(ctx), g.id);
  }
  const r = await printArchive(ctx, ctx.instance, archive, { printerInstanceId, copies, duplex, colorMode }, { lang: archive.lang ?? 'fr', source: source === 'report' ? 'report' : 'copilot', actor: 'copilot' });
  await store.appendDelivery(ctx, iid(ctx), archive.id, r).catch(() => {});
  return { archiveId: archive.id, printerInstanceId, ok: r.ok, ...(r.ok ? {} : { code: r.code }) };
}
