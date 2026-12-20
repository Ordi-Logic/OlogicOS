import { PRESETS, findPreset } from './presets.js';
import { publicCatalog } from './sources.js';
import { validateTemplate, validateDelivery, validateDatabaseConfig, DB_MODULES } from './validate.js';
import { databaseModulesOf } from './access.js';
import { printArchive } from './delivery.js';
import { listPrinters } from './printers.js';
import { generateReport, callRO, resolveDatabaseSection, detectColumns, DB_BLOCK_TIMEOUT_MS } from './engine.js';
import { buildDocument } from './doc.js';
import { exportArchive } from './exporter.js';
import * as store from './store.js';
import { nextSlot } from './schedule.js';

const str = (max = 64) => ({ type: 'string', maxLength: max });
const iidParams = { type: 'object', required: ['id'], properties: { id: str() } };
const sub = (name) => ({ type: 'object', required: ['id', name], properties: { id: str(), [name]: str() } });

/** RBAC : `allowedModules` ('*' ou liste) de l'utilisateur courant. */
export const canReadFor = (user) => {
  const a = user?.role === 'admin' ? '*' : user?.allowedModules ?? '*';
  return (moduleId) => !Array.isArray(a) || a.includes(moduleId);
};
/** Une archive n'est visible que si TOUS ses modules sources sont autorisés pour l'utilisateur. */
export const canSeeArchive = (user, archive) => { const can = canReadFor(user); return (archive.modulesUsed ?? []).every(can); };
const nameOf = (u) => String(u?.displayName ?? String(u?.email ?? 'user').split('@')[0]).slice(0, 60);
const actorOf = (user) => ({ id: nameOf(user), role: user?.role ?? 'viewer', allowedModules: user?.role === 'admin' ? '*' : user?.allowedModules ?? '*' });
const langOf = (v) => (v === 'en' ? 'en' : v === 'fr' ? 'fr' : undefined);
const fail = (code, statusCode) => Object.assign(new Error(code), { code, statusCode });

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const writer = { preHandler: router.requireRole('admin', 'operator') };
  const adminOnly = { preHandler: router.requireRole('admin') };
  /** Fonctionnalité de licence (`ctx.license`, permission license:read) : 402 si l'édition ne l'inclut pas. Jamais appliqué à la supervision existante. */
  const needs = (feature) => async (_req, reply) => {
    if (ctx.license && !ctx.license.hasFeature(feature)) {
      return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', message: 'LICENSE_FEATURE_REQUIRED', feature, edition: ctx.license.getStatus().edition });
    }
  };
  const licensedWriter = { preHandler: [router.requireRole('admin', 'operator'), needs('report-builder')] };
  const inst = async (req) => getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
  /** Un modèle qui interroge des bases n'est lisible / modifiable que par qui peut lire TOUS les modules de bases qu'il référence. */
  const canUseTemplate = (user, t) => databaseModulesOf(t).every(canReadFor(user));
  const loadTemplate = async (req, iid) => {
    const t = await store.getTemplate(ctx, iid, req.params.tid);
    if (!t || !canUseTemplate(req.currentUser, t)) throw fail('not_found', 404);
    return t;
  };
  // Vérifié à l'enregistrement : le planificateur exécute ensuite le modèle avec tous les droits.
  const validated = (req) => {
    const t = validateTemplate(req.body);
    if (!canUseTemplate(req.currentUser, t)) throw fail('forbidden', 403);
    return t;
  };
  store.ensureIndexes(ctx).catch(() => {});

  router.get('/instances/:id/settings', { schema: { params: iidParams } }, async (req) => {
    const i = await inst(req);
    return { ...store.settingsOf(i), hasLogo: !!(await store.getLogo(ctx, i.id)), instanceId: String(i.id) };
  });
  router.get('/instances/:id/logo', { schema: { params: iidParams } }, async (req) => ({ dataUri: await store.getLogo(ctx, (await inst(req)).id) }));
  router.put('/instances/:id/logo', { schema: { params: iidParams }, ...writer }, async (req) => {
    const i = await inst(req);
    await store.setLogo(ctx, i.id, store.validateLogo(req.body?.dataUri));
    return { ok: true };
  });
  router.delete('/instances/:id/logo', { schema: { params: iidParams }, ...writer }, async (req) => { await store.clearLogo(ctx, (await inst(req)).id); return { ok: true }; });

  router.get('/instances/:id/sources', { schema: { params: iidParams } }, async (req) => {
    await inst(req);
    const can = canReadFor(req.currentUser);
    return publicCatalog().filter((s) => can(s.moduleId));
  });
  // Sources de séries temporelles (collections `samples` des modules chargés) pour les blocs graphique.
  router.get('/instances/:id/metric-sources', { schema: { params: iidParams } }, async (req) => {
    await inst(req);
    const can = canReadFor(req.currentUser);
    return (ctx.metrics ? await ctx.metrics.listSources() : []).filter((s) => can(s.moduleId) && s.collections.some((c) => c.name === 'samples'))
      .map((s) => ({ moduleId: s.moduleId, instances: s.instances.filter((x) => x.enabled) }));
  });
  // Données du widget : derniers rapports, favoris et prochains rapports planifiés.
  router.get('/instances/:id/overview', { schema: { params: iidParams } }, async (req) => {
    const i = await inst(req);
    const templates = (await store.listTemplates(ctx, i.id)).filter((t) => canUseTemplate(req.currentUser, t));
    const light = (await store.listArchives(ctx, i.id, { limit: 20 })).filter((a) => canSeeArchive(req.currentUser, a)).slice(0, 3);
    // La liste d'archives est allégée (sans templateSnapshot) : on y joint le nom du modèle (courant, sinon celui figé dans l'archive).
    const byId = new Map(templates.map((t) => [t.id, t.name]));
    const recent = await Promise.all(light.map(async (a) => ({ ...a, templateName: byId.get(a.templateId) ?? (await store.getArchive(ctx, i.id, a.id))?.templateSnapshot?.name ?? null })));
    const upcoming = templates.filter((t) => t.schedule?.enabled).map((t) => ({ templateId: t.id, name: t.name, at: nextSlot(t.schedule)?.toISOString() ?? null })).filter((x) => x.at).sort((a, b) => a.at.localeCompare(b.at)).slice(0, 3);
    return { recent, favorites: templates.filter((t) => t.favorite).slice(0, 4).map((t) => ({ id: t.id, name: t.name })), upcoming };
  });
  router.get('/instances/:id/presets', { schema: { params: iidParams } }, async (req) => { await inst(req); return PRESETS; });

  router.get('/instances/:id/templates', { schema: { params: iidParams } }, async (req) => (await store.listTemplates(ctx, (await inst(req)).id)).filter((t) => canUseTemplate(req.currentUser, t)));
  router.get('/instances/:id/templates/:tid', { schema: { params: sub('tid') } }, async (req) => loadTemplate(req, (await inst(req)).id));
  router.post('/instances/:id/templates', { schema: { params: iidParams }, ...licensedWriter }, async (req, reply) => {
    const i = await inst(req);
    const t = await store.saveTemplate(ctx, i.id, validated(req), { user: nameOf(req.currentUser) });
    ctx.events.emit('report-builder.updated', { ts: Date.now() }, { instanceId: String(i.id) });
    return reply.code(201).send(t);
  });
  router.put('/instances/:id/templates/:tid', { schema: { params: sub('tid') }, ...licensedWriter }, async (req) => {
    const i = await inst(req);
    const value = validated(req);
    await loadTemplate(req, i.id);
    const t = await store.saveTemplate(ctx, i.id, value, { id: req.params.tid });
    if (!t) throw fail('not_found', 404);
    ctx.events.emit('report-builder.updated', { ts: Date.now() }, { instanceId: String(i.id) });
    return t;
  });
  router.delete('/instances/:id/templates/:tid', { schema: { params: sub('tid') }, ...writer }, async (req) => {
    const i = await inst(req);
    await loadTemplate(req, i.id);
    if (!(await store.deleteTemplate(ctx, i.id, req.params.tid))) throw fail('not_found', 404);
    ctx.events.emit('report-builder.updated', { ts: Date.now() }, { instanceId: String(i.id) });
    return { ok: true };
  });
  router.post('/instances/:id/presets/:presetId/clone', { schema: { params: sub('presetId') }, ...licensedWriter }, async (req, reply) => {
    const i = await inst(req);
    const p = findPreset(req.params.presetId);
    if (!p) throw fail('not_found', 404);
    const { presetId, ...tpl } = p;
    const t = await store.saveTemplate(ctx, i.id, validateTemplate(tpl), { user: nameOf(req.currentUser) });
    return reply.code(201).send(t);
  });

  const genBody = { type: 'object', additionalProperties: false, properties: { periodDays: { type: 'integer', minimum: 1, maximum: 90 }, from: str(40), to: str(40), includeAi: { type: 'boolean' }, lang: { enum: ['fr', 'en'] }, delivery: { type: 'object' } } };
  const periodOf = (b) => (b.from || b.to ? { from: b.from, to: b.to } : { periodDays: b.periodDays ?? 7 });
  router.post('/instances/:id/templates/:tid/generate', { schema: { params: sub('tid'), body: genBody }, ...licensedWriter }, async (req) => {
    const i = await inst(req);
    await loadTemplate(req, i.id);
    const a = await generateReport(ctx, i, { templateId: req.params.tid, period: periodOf(req.body ?? {}), includeAi: req.body?.includeAi === true, actor: actorOf(req.currentUser), trigger: 'manual', lang: langOf(req.body?.lang) ?? 'fr', delivery: validateDelivery(req.body?.delivery) });
    return { id: a.id, status: a.status, failedSections: a.failedSections, generatedAt: a.generatedAt, deliveries: a.deliveries ?? [] };
  });
  // Aperçu éphémère du Constructeur : jamais archivé.
  router.post('/instances/:id/preview', { schema: { params: iidParams, body: { type: 'object', required: ['template'], properties: { ...genBody.properties, template: { type: 'object' } } } }, ...licensedWriter }, async (req) => {
    const i = await inst(req);
    const a = await generateReport(ctx, i, { template: req.body.template, period: periodOf(req.body), includeAi: false, actor: actorOf(req.currentUser), trigger: 'manual', persist: false, skipDatabase: true, lang: langOf(req.body.lang) ?? 'fr' });
    const logo = a.templateSnapshot.branding.logo === 'custom' ? await store.getLogo(ctx, i.id) : null;
    return buildDocument({ ...a, id: 'preview' }, { lang: langOf(req.body.lang) ?? 'fr', logo });
  });

  // ── Sources de bases de données (éditeur visuel). admin|operator : la structure d'une base est déjà une information sensible. ──
  const dbActor = (req) => `${req.currentUser?.role ?? 'user'}:${nameOf(req.currentUser)}`.slice(0, 80);
  const dbFailure = (reply, e) => {
    const code = e.reason ?? e.code ?? 'error';
    return reply.code(code === 'FORBIDDEN' ? 403 : code === 'TIMEOUT' ? 504 : 422).send({ error: code, message: code });
  };
  router.get('/instances/:id/db-sources', { schema: { params: iidParams }, ...writer }, async (req) => {
    await inst(req);
    const can = canReadFor(req.currentUser);
    const lists = await Promise.all(Object.entries(DB_MODULES).filter(([m]) => can(m)).map(async ([moduleId, def]) => {
      try {
        const v = await callRO(ctx, 'ologicos_list_instances', { moduleId }, { modules: ['*'], actor: dbActor(req) });
        return (Array.isArray(v) ? v : v?.instances ?? []).filter((x) => x.enabled !== false)
          .map((x) => ({ moduleId, engine: def.engine, modes: def.modes, instanceId: String(x.instanceId ?? x.id), name: x.name, status: typeof x.status === 'string' ? x.status : x.status?.state ?? 'unknown' }));
      } catch { return []; }
    }));
    return lists.flat();
  });
  router.get('/instances/:id/db-sources/:moduleId/:instanceId/schema', {
    schema: {
      params: { type: 'object', required: ['id', 'moduleId', 'instanceId'], properties: { id: str(), moduleId: { enum: Object.keys(DB_MODULES) }, instanceId: str() } },
      querystring: { type: 'object', additionalProperties: false, properties: { database: str(255), schema: str(255), name: str(255) } },
    }, ...writer,
  }, async (req, reply) => {
    await inst(req);
    const { moduleId, instanceId } = req.params;
    if (!canReadFor(req.currentUser)(moduleId)) throw fail('forbidden', 403);
    try {
      return await callRO(ctx, `${DB_MODULES[moduleId].tool}_report_introspect`, { ...req.query, instanceId }, { modules: [moduleId], actor: dbActor(req), internal: true, timeoutMs: DB_BLOCK_TIMEOUT_MS });
    } catch (e) { return dbFailure(reply, e); }
  });
  router.post('/instances/:id/db-sources/preview', {
    schema: { params: iidParams, body: { type: 'object', required: ['config'], additionalProperties: false, properties: { config: { type: 'object' }, detect: { type: 'boolean' }, periodDays: { type: 'integer', minimum: 1, maximum: 90 }, lang: { enum: ['fr', 'en'] } } } },
    ...licensedWriter,
  }, async (req, reply) => {
    await inst(req);
    // `detect` : seuls la source et la requête comptent, la mise en forme n'est pas encore définie.
    const detect = req.body.detect === true;
    const config = validateDatabaseConfig(detect ? { source: req.body.config.source, query: req.body.config.query, columns: [{ field: '_' }] } : req.body.config, 'config');
    if (!canReadFor(req.currentUser)(config.source.moduleId)) throw fail('forbidden', 403);
    const lang = langOf(req.body.lang) ?? 'fr';
    const periodEnd = new Date();
    const periodStart = new Date(periodEnd.getTime() - (req.body.periodDays ?? 30) * 86_400_000);
    if (detect) {
      try { return { fields: await detectColumns(ctx, config, { canRead: canReadFor(req.currentUser), actor: dbActor(req), periodStart, periodEnd }) }; } catch (e) { return dbFailure(reply, e); }
    }
    let data;
    try {
      data = await resolveDatabaseSection(ctx, config, { canRead: canReadFor(req.currentUser), actor: dbActor(req), periodStart, periodEnd, maxRows: 25 });
    } catch (e) { return dbFailure(reply, e); }
    return buildDocument({ id: 'preview', generatedAt: periodEnd, periodStart, periodEnd, templateSnapshot: { name: { fr: '', en: '' }, branding: { toc: false }, sections: [{ id: 'preview', type: 'database_query_report', config }] }, resolvedData: { preview: { status: 'ok', data } } }, { lang });
  });

  router.get('/instances/:id/archives', { schema: { params: iidParams, querystring: { type: 'object', properties: { templateId: str(), from: str(40), to: str(40), limit: { type: 'integer', minimum: 1, maximum: 200 } } } } }, async (req) => {
    const i = await inst(req);
    const f = req.query.from ? new Date(req.query.from) : undefined; const t = req.query.to ? new Date(req.query.to) : undefined;
    if ((f && Number.isNaN(+f)) || (t && Number.isNaN(+t))) throw fail('invalid_input', 400);
    return (await store.listArchives(ctx, i.id, { templateId: req.query.templateId, from: f, to: t, limit: req.query.limit ?? 50 })).filter((a) => canSeeArchive(req.currentUser, a));
  });
  const loadArchive = async (req) => {
    const i = await inst(req);
    const a = await store.getArchive(ctx, i.id, req.params.aid);
    if (!a || !canSeeArchive(req.currentUser, a)) throw fail('not_found', 404);
    return { i, a };
  };
  router.get('/instances/:id/archives/:aid', { schema: { params: sub('aid') } }, async (req) => (await loadArchive(req)).a);
  // Modèle de rendu (blocs + géométrie des graphiques) : la visionneuse l'affiche tel quel (fidélité écran = papier = exports).
  router.get('/instances/:id/archives/:aid/document', { schema: { params: sub('aid'), querystring: { type: 'object', properties: { lang: { enum: ['fr', 'en'] } } } } }, async (req) => {
    const { i, a } = await loadArchive(req);
    const logo = a.templateSnapshot.branding.logo === 'custom' ? await store.getLogo(ctx, i.id) : null;
    return buildDocument(a, { lang: langOf(req.query.lang) ?? a.lang, logo });
  });
  // ── Impression sur une imprimante du module `printers` (destination de livraison) ─────────────────
  const canUsePrinters = (user) => canReadFor(user)('printers');
  router.get('/instances/:id/printers', { schema: { params: iidParams } }, async (req) => {
    await inst(req);
    if (!canUsePrinters(req.currentUser)) return [];
    try { return await listPrinters(ctx); } catch { return []; }
  });
  router.post('/instances/:id/archives/:aid/print', {
    schema: { params: sub('aid'), body: { type: 'object', required: ['printerInstanceId'], additionalProperties: false, properties: { printerInstanceId: str(), copies: { type: 'integer', minimum: 1, maximum: 10 }, duplex: { type: 'boolean' }, colorMode: { enum: ['auto', 'monochrome', 'color'] }, lang: { enum: ['fr', 'en'] } } } }, ...writer,
  }, async (req, reply) => {
    const { i, a } = await loadArchive(req);
    if (!canUsePrinters(req.currentUser)) throw fail('forbidden', 403);
    const { printerInstanceId, copies, duplex, colorMode, lang } = req.body;
    const r = await printArchive(ctx, i, a, { printerInstanceId, copies, duplex, colorMode }, { lang: langOf(lang) ?? a.lang, source: 'report', actor: nameOf(req.currentUser) });
    await store.appendDelivery(ctx, i.id, a.id, r).catch(() => {});
    if (!r.ok) reply.code(r.code === 'invalid_input' ? 400 : r.code === 'PRINTERS_UNAVAILABLE' ? 503 : 409);
    return r;
  });
  router.delete('/instances/:id/archives/:aid', { schema: { params: sub('aid') }, ...adminOnly }, async (req) => {
    const i = await inst(req);
    if (!(await store.deleteArchive(ctx, i.id, req.params.aid))) throw fail('not_found', 404);
    return { ok: true };
  });
  router.get('/instances/:id/archives/:aid/export/:format', { schema: { params: { type: 'object', required: ['id', 'aid', 'format'], properties: { id: str(), aid: str(), format: { enum: ['pdf', 'html', 'md', 'csv'] } } }, querystring: { type: 'object', properties: { lang: { enum: ['fr', 'en'] }, section: str() } } } }, async (req, reply) => {
    const { i, a } = await loadArchive(req);
    const logo = a.templateSnapshot.branding.logo === 'custom' ? await store.getLogo(ctx, i.id) : null;
    const out = exportArchive(a, req.params.format, { lang: langOf(req.query.lang), logo, sectionId: req.query.section });
    reply.header('Content-Type', out.mime).header('Content-Disposition', `attachment; filename="${out.name}"`).header('Cache-Control', 'private, no-store');
    return reply.send(out.body);
  });
}
