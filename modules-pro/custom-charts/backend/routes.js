import { buildCatalog, filterCatalog, liveValue, invalidateCatalog } from './catalog.js';
import { loadBoard, saveBoard } from './store.js';
import { validateBoard, validateQuery } from './validate.js';
import { runQuery } from './query.js';
import { rebuildIndex } from './probes.js';
import { TEMPLATES, resolveTemplate } from './templates.js';
import { DB_MODULES, introspect, listDbInstances } from './dbSource.js';

const str = (max = 64) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str() } };

/** RBAC : `allowedModules` ('*' ou liste) de l'utilisateur courant ; les propres sondes du module restent lisibles. */
export const canReadFor = (user, self = 'custom-charts') => {
  const a = user?.allowedModules ?? '*';
  return (moduleId) => moduleId === self || a === '*' || (Array.isArray(a) && a.includes(moduleId));
};

const nameOf = (u) => String(u?.displayName ?? String(u?.email ?? 'user').split('@')[0]).slice(0, 60);
/** Principal des appels aux modules de bases de données : `role:nom`, jamais de secret. */
const dbActor = (user) => `${user?.role ?? 'user'}:${nameOf(user)}`.slice(0, 80);
const dbFail = (reply, e) => {
  const code = /^[A-Za-z_]{1,40}$/.test(e?.code ?? '') ? e.code : 'error';
  return reply.code(code === 'FORBIDDEN' ? 403 : code === 'TIMEOUT' ? 504 : 422).send({ error: code, message: code });
};

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const writer = { preHandler: router.requireRole('admin', 'operator') };

  router.get('/catalog', async (req) => filterCatalog(await buildCatalog(ctx), canReadFor(req.currentUser)));

  router.get('/catalog/value', {
    schema: { querystring: { type: 'object', required: ['moduleId', 'instanceId', 'path'], properties: { moduleId: str(40), instanceId: str(), path: str(120), collection: str(41) } } },
  }, async (req, reply) => {
    if (!canReadFor(req.currentUser)(req.query.moduleId)) return reply.code(403).send({ error: 'forbidden' });
    return (await liveValue(ctx, req.query)) ?? { value: null, ts: null };
  });

  // Sources « base de données » (lecture seule) : instances disponibles puis schéma navigable (bases → tables → champs).
  router.get('/db-sources', writer, async (req) => {
    const can = canReadFor(req.currentUser);
    const lists = await Promise.all(Object.keys(DB_MODULES).filter(can).map((m) => listDbInstances(ctx, m, dbActor(req.currentUser)).catch(() => [])));
    return lists.flat();
  });

  router.get('/db-sources/:moduleId/:instanceId/schema', {
    schema: {
      params: { type: 'object', required: ['moduleId', 'instanceId'], properties: { moduleId: { enum: Object.keys(DB_MODULES) }, instanceId: str() } },
      querystring: { type: 'object', additionalProperties: false, properties: { database: str(255), schema: str(255), name: str(255) } },
    }, ...writer,
  }, async (req, reply) => {
    const { moduleId, instanceId } = req.params;
    if (!canReadFor(req.currentUser)(moduleId)) return reply.code(403).send({ error: 'forbidden' });
    try { return await introspect(ctx, moduleId, { ...req.query, instanceId }, dbActor(req.currentUser)); } catch (e) { return dbFail(reply, e); }
  });

  router.get('/events', async (req) => {
    const canRead = canReadFor(req.currentUser);
    return (ctx.catalog?.listEvents() ?? []).filter((e) => !e.moduleId || canRead(e.moduleId)).map((e) => e.type).sort();
  });

  router.get('/templates', async (req) => {
    const canRead = canReadFor(req.currentUser);
    const catalog = filterCatalog(await buildCatalog(ctx), canRead);
    return TEMPLATES.map((t) => resolveTemplate(t, catalog, canRead));
  });

  router.get('/instances/:id/board', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, name: inst.name, config: { refreshSec: inst.config?.refreshSec ?? 30, defaultRange: inst.config?.defaultRange ?? '6h' }, board: await loadBoard(ctx, inst.id) };
  });

  router.put('/instances/:id/board', { schema: { params }, ...writer }, async (req) => {
    const inst = await getInstance(req.params.id);
    const canRead = canReadFor(req.currentUser);
    const board = validateBoard(req.body);
    for (const c of board.charts) for (const s of c.series) if (!canRead(s.moduleId)) throw Object.assign(new Error('forbidden'), { statusCode: 403 });
    const saved = await saveBoard(ctx, inst.id, board);
    await rebuildIndex(ctx).catch(() => {});
    invalidateCatalog();
    ctx.events.emit('custom-charts.updated', { ts: Date.now() }, { instanceId: inst.id });
    return saved;
  });

  // Lecture seule malgré le POST (corps volumineux) : autorisé aux viewers via `viewerWrite`.
  router.post('/instances/:id/query', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    const q = validateQuery(req.body ?? {});
    const board = q.draft ?? await loadBoard(ctx, inst.id);
    return runQuery(ctx, board, { range: q.range, from: q.from, to: q.to, chartIds: q.chartIds, boardInstanceId: inst.id, canRead: canReadFor(req.currentUser), actor: dbActor(req.currentUser) });
  });
}
