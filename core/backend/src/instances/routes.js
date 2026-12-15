const id = { type: 'string', pattern: '^[0-9a-fA-F]{24}$|^[A-Za-z0-9_-]{1,40}$' };

import { canAccessModule } from '../auth/access.js';

/** Quota de licence atteint : corps explicite { error, message, limit, current, edition } (l'UI affiche un message clair). */
const licenseFail = (reply, e) => (e?.code === 'LICENSE_INSTANCE_LIMIT_REACHED'
  ? reply.code(402).send({ error: e.code, message: e.code, ...e.license })
  : null);

/** API cœur générique : /api/modules (catalogue) et /api/instances (CRUD). JWT exigé par le hook global. */
export async function coreModuleRoutes(app, { registry, service }) {
  const admin = { preHandler: app.requireRole('admin') };

  app.get('/api/modules', async (req) =>
    [...registry.values()].filter((e) => canAccessModule(req.currentUser, e.moduleId)).map((e) => ({
      id: e.moduleId, status: e.status, error: e.error,
      version: e.manifest?.version ?? null, manifest: e.manifest,
    })));

  app.get('/api/instances', { schema: { querystring: { type: 'object', properties: { moduleId: { type: 'string' } } } } },
    async (req) => (await service.list({ moduleId: req.query.moduleId })).filter((i) => canAccessModule(req.currentUser, i.moduleId)));

  app.get('/api/instances/:id', { schema: { params: { type: 'object', properties: { id } } } },
    async (req, reply) => {
      const inst = await service.get(req.params.id);
      return canAccessModule(req.currentUser, inst.moduleId) ? inst : reply.code(404).send({ error: 'not_found' });
    });

  app.post('/api/instances', {
    ...admin,
    schema: { body: { type: 'object', required: ['moduleId', 'name'], properties: { moduleId: { type: 'string' } } } },
  }, async (req, reply) => {
    try {
      const created = await service.create(req.body.moduleId, req.body, req.currentUser);
      return reply.code(201).send(created);
    } catch (e) { return licenseFail(reply, e) ?? Promise.reject(e); }
  });

  app.patch('/api/instances/:id', { ...admin, schema: { params: { type: 'object', properties: { id } }, body: { type: 'object' } } },
    async (req, reply) => {
      try { return await service.update(req.params.id, req.body); } catch (e) { return licenseFail(reply, e) ?? Promise.reject(e); }
    });

  app.delete('/api/instances/:id', { ...admin, schema: { params: { type: 'object', properties: { id } } } }, async (req) => {
    await service.remove(req.params.id); // le hook `removed` purge jobs et données
    return { ok: true };
  });
}
