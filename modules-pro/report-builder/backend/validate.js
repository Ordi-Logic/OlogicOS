// Validation stricte des modèles de rapports : clés inconnues rejetées, bornes vérifiées, aucun hex/HTML accepté.
import { isValidPath } from './chart-query.js';
import { SOURCES, findSource } from './sources.js';

export const CATEGORIES = ['infrastructure', 'security-network', 'backup-compliance', 'energy-ops', 'executive'];
export const SECTION_TYPES = ['executive-summary', 'kpi-grid', 'module-table', 'chart-block', 'alerts-digest', 'text-notes', 'database_query_report'];
export const RANGES = ['24h', '7d', '30d'];
export const SEVERITIES = ['info', 'warning', 'error', 'critical'];
export const AGGS = ['avg', 'max', 'min', 'last'];
export const MAX_SECTIONS = 30;

const err = (where) => Object.assign(new Error('invalid_input'), { code: 'invalid_input', statusCode: 400, where });
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const only = (o, keys, where) => { if (!isObj(o)) throw err(where); for (const k of Object.keys(o)) if (!keys.includes(k)) throw err(`${where}.${k}`); };
const str = (v, max, where, { min = 0, optional = false } = {}) => {
  if ((v === undefined || v === null) && optional) return undefined;
  if (typeof v !== 'string' || v.length < min || v.length > max) throw err(where);
  return v;
};
const oneOf = (v, list, where, def) => { if (v === undefined && def !== undefined) return def; if (!list.includes(v)) throw err(where); return v; };
const int = (v, lo, hi, where, def) => { if (v === undefined && def !== undefined) return def; if (!Number.isInteger(v) || v < lo || v > hi) throw err(where); return v; };
const bool = (v, def = false) => (v === undefined ? def : v === true);
const id = (v, where) => { if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw err(where); return v; };
const i18n = (v, max, where) => {
  if (typeof v === 'string') { str(v, max, where, { min: 1 }); return { fr: v, en: v }; }
  only(v, ['fr', 'en'], where);
  return { fr: str(v.fr ?? v.en, max, `${where}.fr`, { min: 1 }), en: str(v.en ?? v.fr, max, `${where}.en`, { min: 1 }) };
};

// ── Section « données de base de données » ──────────────────────────────────────────────────────────
/** Modules de bases de données interrogeables : préfixe de leurs outils MCP internes et modes de requête acceptés. */
export const DB_MODULES = {
  'postgres-manager': { tool: 'postgres_manager', engine: 'PostgreSQL', modes: ['table', 'sql'] },
  'mysql-manager': { tool: 'mysql_manager', engine: 'MySQL / MariaDB', modes: ['table', 'sql'] },
  'sqlserver-manager': { tool: 'sqlserver_manager', engine: 'SQL Server', modes: ['table', 'sql'] },
  'oracle-manager': { tool: 'oracle_manager', engine: 'Oracle', modes: ['table', 'sql'] },
  'mongodb-manager': { tool: 'mongodb_manager', engine: 'MongoDB', modes: ['find', 'aggregate'] },
};
export const FILTER_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'isNull', 'notNull'];
export const COLUMN_FORMATS = ['text', 'number', 'currency', 'date', 'datetime', 'boolean', 'badge'];
export const OPERATIONS = ['count', 'sum', 'avg', 'min', 'max'];
export const DIRECTIONS = ['asc', 'desc'];
const NUMERIC_FORMATS = new Set(['number', 'currency']);

const field = (v, where) => str(v, 255, where, { min: 1 });
const list = (v, min, max, where) => { const a = v ?? []; if (!Array.isArray(a) || a.length < min || a.length > max) throw err(where); return a; };
/** Filtre / pipeline MongoDB : accepté en objet ou en texte, conservé en TEXTE (les clés `$…` ne sont jamais des clés de document stocké). */
function jsonText(v, kind, where) {
  let parsed = v;
  if (typeof v === 'string') { try { parsed = JSON.parse(v); } catch { throw err(where); } }
  if (kind === 'array' ? !Array.isArray(parsed) : !isObj(parsed)) throw err(where);
  const text = JSON.stringify(parsed);
  if (text.length > 64 * 1024) throw err(where);
  return text;
}

function validateDbQuery(q, modes, w) {
  if (!isObj(q)) throw err(w);
  const mode = oneOf(q.mode, modes, `${w}.mode`);
  const period = q.periodField === undefined || q.periodField === '' ? {} : { periodField: field(q.periodField, `${w}.periodField`) };
  switch (mode) {
    case 'sql':
      only(q, ['mode', 'sql'], w);
      if (!/^\s*(\(|--|\/\*|select\b|with\b)/i.test(str(q.sql, 20_000, `${w}.sql`, { min: 1 }))) throw err(`${w}.sql`);
      return { mode, sql: q.sql };
    case 'table': {
      only(q, ['mode', 'schema', 'name', 'whereFilters', 'periodField'], w);
      const schema = q.schema === undefined || q.schema === '' ? {} : { schema: field(q.schema, `${w}.schema`) };
      const whereFilters = list(q.whereFilters, 0, 20, `${w}.whereFilters`).map((f, k) => {
        const fw = `${w}.whereFilters[${k}]`;
        only(f, ['field', 'op', 'value'], fw);
        const op = oneOf(f.op, FILTER_OPS, `${fw}.op`);
        if (op === 'isNull' || op === 'notNull') return { field: field(f.field, `${fw}.field`), op };
        const ok = (typeof f.value === 'string' && f.value.length <= 1000) || (typeof f.value === 'number' && Number.isFinite(f.value)) || typeof f.value === 'boolean';
        if (!ok) throw err(`${fw}.value`);
        return { field: field(f.field, `${fw}.field`), op, value: f.value };
      });
      return { mode, ...schema, name: field(q.name, `${w}.name`), whereFilters, ...period };
    }
    case 'find':
      only(q, ['mode', 'collection', 'filterJson', 'periodField'], w);
      return { mode, collection: field(q.collection, `${w}.collection`), filterJson: jsonText(q.filterJson ?? {}, 'object', `${w}.filterJson`), ...period };
    default: {
      only(q, ['mode', 'collection', 'aggregationPipeline'], w);
      const text = jsonText(q.aggregationPipeline, 'array', `${w}.aggregationPipeline`);
      if (/"\$(out|merge|where|function|accumulator)"\s*:/.test(text)) throw err(`${w}.aggregationPipeline`);
      return { mode: 'aggregate', collection: field(q.collection, `${w}.collection`), aggregationPipeline: text };
    }
  }
}

export function validateDatabaseConfig(c, cw) {
  only(c, ['source', 'query', 'columns', 'groupBy', 'aggregations', 'sortBy', 'summaryOnly', 'maxRows'], cw);
  only(c.source, ['moduleId', 'instanceId', 'database'], `${cw}.source`);
  const moduleId = oneOf(c.source.moduleId, Object.keys(DB_MODULES), `${cw}.source.moduleId`);
  const source = { moduleId, instanceId: id(c.source.instanceId, `${cw}.source.instanceId`), database: field(c.source.database, `${cw}.source.database`) };
  const query = validateDbQuery(c.query, DB_MODULES[moduleId].modes, `${cw}.query`);
  if (moduleId !== 'mysql-manager' && query.mode === 'table' && !query.schema) throw err(`${cw}.query.schema`);
  const columns = list(c.columns, 1, 40, `${cw}.columns`).map((x, k) => {
    const w = `${cw}.columns[${k}]`;
    only(x, ['field', 'label', 'format', 'currency', 'align', 'width'], w);
    const format = oneOf(x.format, COLUMN_FORMATS, `${w}.format`, 'text');
    const currency = x.currency ?? 'CAD';
    if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw err(`${w}.currency`);
    const width = x.width ?? 1;
    if (typeof width !== 'number' || !(width >= 0.5 && width <= 10)) throw err(`${w}.width`);
    const f = field(x.field, `${w}.field`);
    return { field: f, label: str(x.label || f, 120, `${w}.label`), format, ...(format === 'currency' ? { currency } : {}), align: oneOf(x.align, ['left', 'center', 'right'], `${w}.align`, NUMERIC_FORMATS.has(format) ? 'right' : 'left'), width };
  });
  if (new Set(columns.map((x) => x.field)).size !== columns.length) throw err(`${cw}.columns`);
  const aggregations = list(c.aggregations, 0, 10, `${cw}.aggregations`).map((a, k) => {
    const w = `${cw}.aggregations[${k}]`;
    only(a, ['field', 'operation', 'label'], w);
    const operation = oneOf(a.operation, OPERATIONS, `${w}.operation`);
    const f = field(a.field ?? (operation === 'count' ? '*' : undefined), `${w}.field`);
    if (f === '*' && operation !== 'count') throw err(`${w}.field`);
    return { field: f, operation, label: str(a.label ?? '', 120, `${w}.label`) };
  });
  const groupBy = list(c.groupBy, 0, 3, `${cw}.groupBy`).map((g, k) => {
    const w = `${cw}.groupBy[${k}]`;
    only(g, ['field', 'label', 'sortDirection', 'sortByAggregation', 'pageBreakBetweenGroups'], w);
    const out = { field: field(g.field, `${w}.field`), label: str(g.label ?? '', 120, `${w}.label`), sortDirection: oneOf(g.sortDirection, DIRECTIONS, `${w}.sortDirection`, 'asc'), pageBreakBetweenGroups: bool(g.pageBreakBetweenGroups) };
    if (g.sortByAggregation !== undefined && g.sortByAggregation !== null) {
      only(g.sortByAggregation, ['index', 'direction'], `${w}.sortByAggregation`);
      out.sortByAggregation = { index: int(g.sortByAggregation.index, 0, aggregations.length - 1, `${w}.sortByAggregation.index`), direction: oneOf(g.sortByAggregation.direction, DIRECTIONS, `${w}.sortByAggregation.direction`, 'desc') };
    }
    return out;
  });
  if (new Set(groupBy.map((g) => g.field)).size !== groupBy.length) throw err(`${cw}.groupBy`);
  const sortBy = list(c.sortBy, 0, 5, `${cw}.sortBy`).map((s, k) => {
    const w = `${cw}.sortBy[${k}]`;
    only(s, ['field', 'direction', 'nullsLast'], w);
    return { field: field(s.field, `${w}.field`), direction: oneOf(s.direction, DIRECTIONS, `${w}.direction`, 'asc'), nullsLast: bool(s.nullsLast, true) };
  });
  const summaryOnly = bool(c.summaryOnly);
  if (summaryOnly && !groupBy.length) throw err(`${cw}.summaryOnly`);
  return { source, query, columns, groupBy, aggregations, sortBy, summaryOnly, maxRows: int(c.maxRows, 1, 10_000, `${cw}.maxRows`, 5000) };
}

function validateSection(s, i) {
  const w = `sections[${i}]`;
  only(s, ['id', 'type', 'title', 'config'], w);
  const type = oneOf(s.type, SECTION_TYPES, `${w}.type`);
  const c = s.config ?? {};
  const out = { id: id(s.id, `${w}.id`), type, ...(s.title !== undefined ? { title: i18n(s.title, 120, `${w}.title`) } : {}) };
  const cw = `${w}.config`;
  switch (type) {
    case 'executive-summary':
      only(c, ['markdown', 'ai'], cw);
      out.config = { markdown: str(c.markdown ?? '', 4000, `${cw}.markdown`), ai: bool(c.ai) };
      break;
    case 'text-notes':
      only(c, ['markdown'], cw);
      out.config = { markdown: str(c.markdown ?? '', 8000, `${cw}.markdown`) };
      break;
    case 'kpi-grid': {
      only(c, ['items'], cw);
      if (!Array.isArray(c.items) || c.items.length < 2 || c.items.length > 6) throw err(`${cw}.items`);
      out.config = { items: c.items.map((it, k) => {
        only(it, ['sourceId', 'kpi'], `${cw}.items[${k}]`);
        const src = findSource(it.sourceId);
        if (!src || !src.kpis?.[it.kpi]) throw err(`${cw}.items[${k}].kpi`);
        return { sourceId: it.sourceId, kpi: it.kpi };
      }) };
      break;
    }
    case 'module-table': {
      only(c, ['sourceId', 'columns', 'limit'], cw);
      const src = findSource(c.sourceId);
      if (!src?.columns) throw err(`${cw}.sourceId`);
      const keys = src.columns.map((x) => x.key);
      const cols = c.columns ?? keys;
      if (!Array.isArray(cols) || cols.length < 1 || cols.length > 12 || cols.some((k) => !keys.includes(k)) || new Set(cols).size !== cols.length) throw err(`${cw}.columns`);
      out.config = { sourceId: c.sourceId, columns: cols, limit: int(c.limit, 1, 500, `${cw}.limit`, 100) };
      break;
    }
    case 'chart-block': {
      only(c, ['range', 'series'], cw);
      if (!Array.isArray(c.series) || c.series.length < 1 || c.series.length > 6) throw err(`${cw}.series`);
      out.config = {
        range: oneOf(c.range, RANGES, `${cw}.range`, '7d'),
        series: c.series.map((x, k) => {
          const sw = `${cw}.series[${k}]`;
          only(x, ['moduleId', 'instanceId', 'metricPath', 'label', 'unit', 'aggregation'], sw);
          if (typeof x.moduleId !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(x.moduleId)) throw err(`${sw}.moduleId`);
          if (!isValidPath(x.metricPath)) throw err(`${sw}.metricPath`);
          return {
            moduleId: x.moduleId, instanceId: id(x.instanceId, `${sw}.instanceId`), metricPath: x.metricPath,
            label: str(x.label ?? x.metricPath, 60, `${sw}.label`, { min: 1 }), unit: str(x.unit ?? '', 12, `${sw}.unit`),
            aggregation: oneOf(x.aggregation, AGGS, `${sw}.aggregation`, 'avg'),
          };
        }),
      };
      break;
    }
    case 'alerts-digest': {
      only(c, ['modules', 'minSeverity'], cw);
      const mods = c.modules ?? [];
      if (!Array.isArray(mods) || mods.length > 30 || mods.some((m) => typeof m !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(m))) throw err(`${cw}.modules`);
      out.config = { modules: mods, minSeverity: oneOf(c.minSeverity, SEVERITIES.slice(1), `${cw}.minSeverity`, 'warning') };
      break;
    }
    case 'database_query_report':
      out.config = validateDatabaseConfig(c, cw);
      break;
  }
  return out;
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const ids = (v, path) => {
  const a = v ?? [];
  if (!Array.isArray(a) || a.length > 10 || a.some((x) => typeof x !== 'string' || !/^[a-z0-9][a-z0-9-]{1,59}$/.test(x))) throw err(path);
  return [...new Set(a)];
};
/** Livraison d'un rapport via le hub d'intégrations (ids d'instances ; leur existence est vérifiée à l'envoi, jamais ici). */
export function validateDelivery(d) {
  if (d === undefined || d === null) return null;
  only(d, ['format', 'storage', 'email', 'notify', 'print'], 'delivery');
  const e = d.email ?? null;
  if (e) {
    only(e, ['instanceId', 'to'], 'delivery.email');
    if (e.instanceId !== undefined && e.instanceId !== '' && !/^[a-z0-9][a-z0-9-]{1,59}$/.test(e.instanceId)) throw err('delivery.email.instanceId');
    const to = e.to ?? [];
    if (!Array.isArray(to) || to.length > 20 || to.some((x) => typeof x !== 'string' || !EMAIL_RE.test(x) || x.length > 254)) throw err('delivery.email.to');
  }
  const pr = d.print ?? null;
  if (pr) {
    only(pr, ['printerInstanceId', 'copies', 'duplex', 'colorMode'], 'delivery.print');
    if (typeof pr.printerInstanceId !== 'string' || !/^[a-z0-9][a-z0-9-]{1,59}$/.test(pr.printerInstanceId)) throw err('delivery.print.printerInstanceId');
    if (pr.copies !== undefined && (!Number.isInteger(pr.copies) || pr.copies < 1 || pr.copies > 10)) throw err('delivery.print.copies');
    if (pr.duplex !== undefined && typeof pr.duplex !== 'boolean') throw err('delivery.print.duplex');
  }
  const out = {
    format: oneOf(d.format, ['pdf', 'html'], 'delivery.format', 'pdf'),
    storage: ids(d.storage, 'delivery.storage'),
    email: e ? { instanceId: e.instanceId || '', to: e.to ?? [] } : null,
    notify: ids(d.notify, 'delivery.notify'),
    print: pr ? { printerInstanceId: pr.printerInstanceId, copies: pr.copies ?? 1, duplex: pr.duplex ?? true, colorMode: oneOf(pr.colorMode, ['auto', 'monochrome', 'color'], 'delivery.print.colorMode', 'auto') } : null,
  };
  return out.storage.length || out.email || out.notify.length || out.print ? out : null;
}

export function validateTemplate(input) {
  only(input, ['id', 'name', 'description', 'category', 'favorite', 'branding', 'sections', 'schedule', 'delivery'], 'template');
  const b = input.branding ?? {};
  only(b, ['title', 'subtitle', 'logo', 'orientation', 'format', 'toc', 'footerPagination'], 'branding');
  const s = input.schedule ?? {};
  only(s, ['enabled', 'frequency', 'dayOfWeek', 'dayOfMonth', 'hour', 'periodDays'], 'schedule');
  if (!Array.isArray(input.sections) || input.sections.length < 1 || input.sections.length > MAX_SECTIONS) throw err('sections');
  const sections = input.sections.map(validateSection);
  if (new Set(sections.map((x) => x.id)).size !== sections.length) throw err('sections.id');
  return {
    name: i18n(input.name, 120, 'name'),
    description: str(input.description ?? '', 500, 'description'),
    category: oneOf(input.category, CATEGORIES, 'category', 'infrastructure'),
    favorite: bool(input.favorite),
    branding: {
      title: i18n(b.title ?? input.name, 160, 'branding.title'),
      subtitle: b.subtitle === undefined ? { fr: '', en: '' } : { fr: str(b.subtitle.fr ?? '', 200, 'branding.subtitle.fr'), en: str(b.subtitle.en ?? '', 200, 'branding.subtitle.en') },
      logo: oneOf(b.logo, ['default', 'custom'], 'branding.logo', 'default'),
      orientation: oneOf(b.orientation, ['portrait', 'landscape'], 'branding.orientation', 'portrait'),
      format: oneOf(b.format, ['A4', 'Letter'], 'branding.format', 'A4'),
      toc: bool(b.toc, true),
      footerPagination: bool(b.footerPagination, true),
    },
    sections,
    schedule: {
      enabled: bool(s.enabled),
      frequency: oneOf(s.frequency, ['daily', 'weekly', 'monthly'], 'schedule.frequency', 'weekly'),
      dayOfWeek: int(s.dayOfWeek, 0, 6, 'schedule.dayOfWeek', 1),
      dayOfMonth: int(s.dayOfMonth, 1, 28, 'schedule.dayOfMonth', 1),
      hour: int(s.hour, 0, 23, 'schedule.hour', 6),
      periodDays: int(s.periodDays, 1, 90, 'schedule.periodDays', 7),
    },
    delivery: validateDelivery(input.delivery),
  };
}

/** Période d'un rapport : { periodDays } (1–90) ou { from, to } ISO (≤ 90 j). */
export function validatePeriod(p = {}, now = Date.now()) {
  if (p.from !== undefined || p.to !== undefined) {
    const from = Date.parse(p.from); const to = Date.parse(p.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to > now + 60_000 || to - from > 90 * 86_400_000) throw err('period');
    return { periodStart: new Date(from), periodEnd: new Date(to) };
  }
  const d = int(p.periodDays, 1, 90, 'periodDays', 7);
  return { periodStart: new Date(now - d * 86_400_000), periodEnd: new Date(now) };
}

export const validSourceIds = () => SOURCES.map((s) => s.id);
