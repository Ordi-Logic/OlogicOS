// Moteur de génération : résolution parallèle (timeout par bloc), résilience aux sources hors ligne, archive figée.
import { findSource, evalKpi, extractRows } from './sources.js';
import { runChart } from './chart-query.js';
import { buildDigest, aiQuestion } from './digest.js';
import { validatePeriod, validateTemplate, DB_MODULES } from './validate.js';
import { transformDataset, requiredFields, shrinkTree } from './dataReportEngine.js';
import { getTemplate, insertArchive, settingsOf } from './store.js';
import { deliverAndRecord } from './delivery.js';

export const BLOCK_TIMEOUT_MS = 15_000;
export const AI_TIMEOUT_MS = 120_000;
// Requête 15 s côté module + connexion, résolution du catalogue ; sous le délai MCP du cœur (30 s).
export const DB_BLOCK_TIMEOUT_MS = 25_000;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;
const RANK = { info: 0, warning: 1, error: 2, critical: 3 };
const running = new Set();

const withTimeout = (p, ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })), ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('ABORTED'), { code: 'ABORTED' })); }, { once: true });
  Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

/** Appel d'outil MCP en lecture seule ; retourne la valeur ou lève un code générique (jamais de message brut). */
export async function callRO(ctx, toolName, args, { modules, actor, timeoutMs = BLOCK_TIMEOUT_MS, internal = false }) {
  if (!ctx.mcp) throw Object.assign(new Error('UNAVAILABLE'), { code: 'UNAVAILABLE' });
  const r = await withTimeout(ctx.mcp.callTool(toolName, args, { actor, modules, readOnly: true, ...(internal ? { internal: true } : {}) }), timeoutMs);
  if (!r?.found) throw Object.assign(new Error('UNAVAILABLE'), { code: 'UNAVAILABLE' });
  if (r.isError) {
    // Les services internes ne lèvent que des codes génériques (TIMEOUT, AUTH…) : seul ce format est conservé.
    const reason = internal && /^[A-Za-z_]{1,40}$/.test(r.message ?? '') ? r.message : null;
    throw Object.assign(new Error('FAILED'), { code: reason === 'TIMEOUT' ? 'TIMEOUT' : 'FAILED', ...(reason ? { reason } : {}) });
  }
  let v = r.value;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { /* texte brut */ } }
  return v;
}

const allowedFn = (allowed) => (m) => allowed === '*' || (Array.isArray(allowed) && allowed.includes(m));
const codeOf = (e) => (e?.code === 'TIMEOUT' ? 'timeout' : 'unavailable');
const instList = (v) => (Array.isArray(v) ? v : Array.isArray(v?.instances) ? v.instances : []);

/** Modules référencés par un modèle (pour le principal MCP et `modulesUsed`). */
export function modulesOf(template) {
  const m = new Set();
  for (const s of template.sections) {
    const c = s.config ?? {};
    if (s.type === 'kpi-grid') for (const it of c.items) { const src = findSource(it.sourceId); if (src) m.add(src.moduleId); }
    if (s.type === 'module-table') { const src = findSource(c.sourceId); if (src) m.add(src.moduleId); }
    if (s.type === 'chart-block') for (const x of c.series) m.add(x.moduleId);
    if (s.type === 'alerts-digest') for (const x of c.modules) m.add(x);
    if (s.type === 'database_query_report') m.add(c.source.moduleId);
  }
  return [...m];
}

async function extractRowsFor(ctx, c, { canRead, actor, periodStart, periodEnd, maxRows = c.maxRows, fields }) {
  const mod = DB_MODULES[c.source.moduleId];
  if (!canRead(c.source.moduleId)) throw Object.assign(new Error('FORBIDDEN'), { code: 'FORBIDDEN', reason: 'FORBIDDEN' });
  const r = await callRO(ctx, `${mod.tool}_report_extract`, {
    instanceId: c.source.instanceId, database: c.source.database, query: c.query, maxRows,
    ...(fields ? { fields } : {}),
    ...(c.query.periodField ? { period: { from: periodStart.toISOString(), to: periodEnd.toISOString() } } : {}),
  }, { modules: [c.source.moduleId], actor, internal: true, timeoutMs: DB_BLOCK_TIMEOUT_MS });
  if (!Array.isArray(r?.rows)) throw Object.assign(new Error('FAILED'), { code: 'FAILED' });
  return r;
}

/** Extrait puis transforme les données d'une section de base de données. Lève un code générique en cas d'échec. */
export async function resolveDatabaseSection(ctx, c, opts) {
  const projected = c.query.mode === 'table' || c.query.mode === 'find';
  const r = await extractRowsFor(ctx, c, { ...opts, ...(projected ? { fields: requiredFields(c) } : {}) });
  return transformDataset(r.rows, c, { truncated: r.truncated === true });
}

/** Noms des colonnes produites par la requête d'une section (modes SQL / pipeline, sans schéma connu d'avance). */
export async function detectColumns(ctx, c, opts) {
  const r = await extractRowsFor(ctx, c, { ...opts, maxRows: 25 });
  return (r.columns ?? []).map(String);
}

/** Mini-cache par génération : une source = au plus un tour d'appels, partagé par KPI et tableaux. */
function makeSourceFetcher(ctx, { modules, actor, periodDays, canRead }) {
  const cache = new Map();
  const instCache = new Map();
  const instances = (moduleId) => {
    if (!instCache.has(moduleId)) instCache.set(moduleId, callRO(ctx, 'ologicos_list_instances', { moduleId }, { modules: ['*'], actor }).then((v) => instList(v).filter((i) => i.enabled !== false)));
    return instCache.get(moduleId);
  };
  return (source) => {
    if (!cache.has(source.id)) {
      cache.set(source.id, (async () => {
        if (!canRead(source.moduleId)) throw Object.assign(new Error('FORBIDDEN'), { code: 'FORBIDDEN' });
        const insts = await instances(source.moduleId);
        if (!insts.length) throw Object.assign(new Error('UNAVAILABLE'), { code: 'UNAVAILABLE' });
        const args = Object.fromEntries(Object.entries(source.args).map(([k, v]) => [k, v === '$periodDays' ? Math.min(periodDays, source.argMax?.[k] ?? 90) : v]));
        if (source.once) {
          const root = await callRO(ctx, source.tool, args, { modules, actor });
          return { roots: [root], rows: extractRows(source, root, null), partial: false };
        }
        const settled = await Promise.allSettled(insts.map((i) => callRO(ctx, source.tool, { ...args, instanceId: i.instanceId ?? i.id }, { modules, actor }).then((root) => ({ root, name: i.name }))));
        const ok = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);
        if (!ok.length) throw settled[0].reason;
        return { roots: ok.map((o) => o.root), rows: ok.flatMap((o) => extractRows(source, o.root, o.name)), partial: ok.length < insts.length };
      })());
    }
    return cache.get(source.id);
  };
}

const decimateRows = (rows, n) => rows.slice(0, n);

async function resolveSection(ctx, s, env) {
  const c = s.config ?? {};
  switch (s.type) {
    case 'executive-summary': case 'text-notes': return { status: 'ok', data: { markdown: c.markdown ?? '' } };
    case 'kpi-grid': {
      const items = await Promise.all(c.items.map(async (it) => {
        const src = findSource(it.sourceId); const kpi = src?.kpis[it.kpi];
        const base = { sourceId: it.sourceId, kpi: it.kpi, label: kpi?.label ?? { fr: it.kpi, en: it.kpi }, unit: kpi?.unit ?? '' };
        try { const r = await withTimeout(env.fetch(src), BLOCK_TIMEOUT_MS); return { ...base, status: 'ok', value: evalKpi(kpi, r.roots, r.rows) }; } catch (e) { return { ...base, status: codeOf(e), value: null }; }
      }));
      return items.some((i) => i.status === 'ok') ? { status: 'ok', data: { items } } : { status: items[0]?.status ?? 'unavailable', data: { items } };
    }
    case 'module-table': {
      const src = findSource(c.sourceId);
      const r = await withTimeout(env.fetch(src), BLOCK_TIMEOUT_MS);
      const cols = src.columns.filter((x) => c.columns.includes(x.key));
      const limit = Math.min(c.limit ?? 100, 500);
      const rows = decimateRows(r.rows, limit).map((row) => Object.fromEntries([...cols.map((x) => [x.key, row[x.key] ?? null]), ['instance', row.instance]]));
      return { status: 'ok', data: { sourceId: src.id, moduleId: src.moduleId, columns: cols, rows, total: r.rows.length, truncated: r.rows.length > limit, partial: r.partial } };
    }
    case 'chart-block': {
      const data = await withTimeout(runChart(ctx, c, { periodEnd: env.periodEnd, canRead: env.canRead }), BLOCK_TIMEOUT_MS);
      return data.series.every((x) => x.error) ? { status: 'unavailable', data } : { status: 'ok', data };
    }
    case 'alerts-digest': {
      const sev = Object.keys(RANK).filter((k) => RANK[k] >= RANK[c.minSeverity]).join(',');
      const mods = (c.modules.length ? c.modules : [null]).filter((m) => m === null || env.canRead(m));
      const results = await Promise.allSettled(mods.map((m) => withTimeout(callRO(ctx, 'ologicos_get_recent_events', { ...(m ? { moduleId: m } : {}), severity: sev, limit: 50 }, { modules: env.modules.length ? env.modules : ['*'], actor: env.actor }), BLOCK_TIMEOUT_MS)));
      if (results.every((r) => r.status === 'rejected')) throw results[0].reason;
      const from = env.periodStart.getTime(); const to = env.periodEnd.getTime();
      const events = results.filter((r) => r.status === 'fulfilled').flatMap((r) => (Array.isArray(r.value) ? r.value : []))
        .filter((e) => { const t = new Date(e.ts).getTime(); return t >= from && t <= to && env.canRead(e.moduleId ?? 'core'); });
      const groups = new Map();
      for (const e of events) {
        const k = e.moduleId ?? 'core';
        const g = groups.get(k) ?? { moduleId: k, counts: { warning: 0, error: 0, critical: 0 }, events: [] };
        if (g.counts[e.severity] !== undefined) g.counts[e.severity]++;
        if (g.events.length < 20) g.events.push({ ts: e.ts, type: e.type, severity: e.severity });
        groups.set(k, g);
      }
      return { status: 'ok', data: { total: events.length, groups: [...groups.values()].sort((a, b) => a.moduleId.localeCompare(b.moduleId)) } };
    }
    case 'database_query_report':
      // L'aperçu automatique du Constructeur n'interroge jamais les bases : il a son propre bouton (25 lignes).
      if (env.skipDatabase) return { status: 'ok', data: { skipped: true } };
      return { status: 'ok', data: await resolveDatabaseSection(ctx, c, env) };
  }
  return { status: 'unavailable' };
}

/** Résout toutes les sections en parallèle (concurrence bornée) ; une section en échec n'abat jamais le rapport. */
export async function resolveSections(ctx, template, env) {
  const out = {};
  const queue = [...template.sections];
  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      try { out[s.id] = await resolveSection(ctx, s, env); } catch (e) { out[s.id] = { status: codeOf(e), data: null }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker));
  return out;
}

function shrink(resolved) {
  let truncated = false;
  for (const r of Object.values(resolved)) {
    if (r?.data?.tree) { if (shrinkTree(r.data, 50)) truncated = true; continue; }
    if (r?.data?.rows?.length > 50) { r.data.rows = r.data.rows.slice(0, 50); r.data.truncated = true; truncated = true; }
  }
  return truncated;
}

/** Synthèse IA via le Co-Pilote (outil MCP lecture seule). Échec = null, jamais d'exception. */
export async function aiSummary(ctx, snapshot, resolved, { lang, actor, canRead }) {
  try {
    if (!canRead('ologicos-copilot')) return null;
    const cop = instList(await callRO(ctx, 'ologicos_list_instances', { moduleId: 'ologicos-copilot' }, { modules: ['*'], actor })).find((i) => i.enabled !== false);
    if (!cop) return null;
    const r = await callRO(ctx, 'ologicos_copilot_ask_diagnostic', { instanceId: cop.instanceId ?? cop.id, question: aiQuestion(buildDigest(snapshot, resolved, lang), lang), language: lang }, { modules: ['ologicos-copilot'], actor, timeoutMs: AI_TIMEOUT_MS });
    const t = typeof r?.report === 'string' ? r.report.trim() : '';
    return t ? t.slice(0, 4000) : null;
  } catch { return null; }
}

/** Indicateurs clés (KPI) à plat d'un rapport résolu. */
export const keyIndicators = (snapshot, resolved) => snapshot.sections.filter((s) => s.type === 'kpi-grid')
  .flatMap((s) => (resolved[s.id]?.data?.items ?? []).map((i) => ({ label: i.label?.en ?? i.kpi, value: i.value, unit: i.unit })));

/**
 * generateReport(ctx, instance, { templateId | template, periodDays | from/to, includeAi, actor, trigger, persist, lang })
 * actor = { id, role, allowedModules: '*' | string[] }.
 */
export async function generateReport(ctx, instance, opts) {
  const { actor = { id: 'system', role: 'admin', allowedModules: '*' }, trigger = 'manual', persist = true, includeAi = false, lang = 'fr' } = opts;
  const iid = String(instance.id ?? instance._id);
  let template;
  if (opts.template) template = { ...validateTemplate(opts.template), id: opts.template.id ?? 'preview' };
  else {
    template = await getTemplate(ctx, iid, opts.templateId);
    if (!template) throw Object.assign(new Error('not_found'), { code: 'not_found', statusCode: 404 });
  }
  if (persist) {
    if (running.has(template.id)) throw Object.assign(new Error('already_running'), { code: 'already_running', statusCode: 409 });
    running.add(template.id);
  }
  try {
    const { periodStart, periodEnd } = validatePeriod(opts.period ?? { periodDays: opts.periodDays });
    const periodDays = Math.max(1, Math.ceil((periodEnd - periodStart) / 86_400_000));
    const canRead = allowedFn(actor.allowedModules ?? '*');
    const used = modulesOf(template);
    // Principal borné aux modules référencés (∩ droits de l'utilisateur) ; toujours lecture seule.
    const modules = used.filter(canRead);
    const mcpActor = `${actor.role ?? 'system'}:${String(actor.id ?? 'system')}`.slice(0, 80);
    const env = { canRead, modules, actor: mcpActor, periodStart, periodEnd, fetch: null, skipDatabase: !persist && opts.skipDatabase === true };
    env.fetch = makeSourceFetcher(ctx, { modules: modules.length ? modules : ['report-builder'], actor: mcpActor, periodDays, canRead });
    const settings = settingsOf(instance);
    const resolved = await resolveSections(ctx, template, env);

    let aiSummaryText = null;
    const wantsAi = includeAi && settings.aiSummaryEnabled && template.sections.some((s) => s.type === 'executive-summary');
    if (wantsAi) aiSummaryText = await aiSummary(ctx, template, resolved, { lang, actor: mcpActor, canRead });

    const failedSections = Object.entries(resolved).filter(([, r]) => r.status !== 'ok').map(([k]) => k);
    const status = failedSections.length === 0 ? 'ok' : failedSections.length === template.sections.length ? 'failed' : 'degraded';
    const doc = {
      templateId: template.id, generatedAt: new Date(), generatedBy: String(actor.id ?? 'system'), trigger, periodStart, periodEnd, periodDays,
      templateSnapshot: template, resolvedData: resolved, aiSummaryText, aiRequested: includeAi && wantsAi, status, failedSections, modulesUsed: used,
      organizationName: settings.organizationName, lang, ...(opts.slot ? { slot: opts.slot } : {}),
    };
    if (Buffer.byteLength(JSON.stringify(resolved)) > MAX_ARCHIVE_BYTES) doc.truncated = shrink(resolved);
    doc.size = Buffer.byteLength(JSON.stringify(resolved));
    if (!persist) return { ...doc, id: null };
    if (status === 'failed') {
      ctx.events.emit('report-builder.failed', { templateId: template.id, trigger }, { instanceId: iid, severity: 'warning', persist: true });
      throw Object.assign(new Error('all_sources_unavailable'), { code: 'all_sources_unavailable', statusCode: 502 });
    }
    const archive = await insertArchive(ctx, iid, doc);
    ctx.events.emit('report-builder.generated', { archiveId: archive.id, templateId: template.id, trigger, status }, { instanceId: iid, severity: 'info', persist: true });
    // Livraison explicite (route/MCP) ou celle du modèle pour une génération planifiée ; best-effort, jamais bloquante pour le rapport.
    const delivery = opts.delivery === undefined ? null : opts.delivery;
    const deliveries = delivery ? await deliverAndRecord(ctx, instance, archive, delivery, { lang }) : [];
    return deliveries.length ? { ...archive, deliveries } : archive;
  } finally {
    if (persist) running.delete(template.id);
  }
}
