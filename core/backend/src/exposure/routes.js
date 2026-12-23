// API cœur de l'opt-in d'exposition : /api/exposure. Mêmes droits que les instances (invisible = 404, écriture = propriétaire ou admin).
import { canAccessModule } from '../auth/access.js';
import { canSee, canManage } from '../auth/ownership.js';
import { CORE_EXPOSURE } from './index.js';

const str = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$' };

export async function exposureRoutes(app, { exposure, service }) {
  app.get('/api/exposure', { schema: { querystring: { type: 'object', properties: { moduleId: str, instanceId: str } } } }, async (req) => {
    const user = req.currentUser;
    const visible = new Map((await service.list({ moduleId: req.query.moduleId }))
      .filter((i) => canAccessModule(user, i.moduleId) && canSee(user, i)).map((i) => [String(i.id), i]));
    // L'exposition du cœur (interface d'OlogicOS) n'a pas d'instance : réservée aux administrateurs.
    const isCore = (x) => x.moduleId === CORE_EXPOSURE.moduleId;
    return (await exposure.catalog({ moduleId: req.query.moduleId }))
      .filter((x) => (isCore(x) ? user?.role === 'admin' : visible.has(x.instanceId)) && (!req.query.instanceId || x.instanceId === req.query.instanceId))
      .map((x) => ({ ...x, canManage: isCore(x) || canManage(user, visible.get(x.instanceId)) }));
  });

  app.put('/api/exposure/:moduleId/:instanceId/:exposeId', {
    preHandler: app.requireRole('admin', 'operator'),
    schema: {
      params: { type: 'object', properties: { moduleId: str, instanceId: str, exposeId: str } },
      body: { type: 'object', additionalProperties: false, properties: { enabled: { type: 'boolean' }, subdomain: { type: ['string', 'null'], maxLength: 63 }, domain: { type: ['string', 'null'], maxLength: 253 }, tls: { type: 'boolean' }, host: { type: ['string', 'null'], maxLength: 253 }, publicPort: { type: ['integer', 'null'], minimum: 1, maximum: 65535 }, middlewares: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 61 } } } },
    },
  }, async (req, reply) => {
    const { moduleId, instanceId, exposeId } = req.params;
    if (moduleId === CORE_EXPOSURE.moduleId) {
      if (req.currentUser?.role !== 'admin') return reply.code(404).send({ error: 'not_found' });
    } else {
      let inst;
      try { inst = await service.get(instanceId); } catch { inst = null; }
      if (!inst || inst.moduleId !== moduleId || !canAccessModule(req.currentUser, moduleId) || !canSee(req.currentUser, inst)) return reply.code(404).send({ error: 'not_found' });
      if (!canManage(req.currentUser, inst)) return reply.code(403).send({ error: 'forbidden', message: 'propriétaire requis' });
    }
    try {
      return await exposure.setIntent(moduleId, instanceId, exposeId, req.body);
    } catch (e) {
      if (e.code === 'NOT_FOUND') return reply.code(404).send({ error: 'not_found' });
      if (e.code === 'INVALID') return reply.code(400).send({ error: 'invalid_input', message: e.field });
      throw e;
    }
  });
}
