import { LEVELS } from './access.js';

/** Droits opérateur / IA sur les stockages qui n'appartiennent pas à un module (connecteurs système, machines SSH). Admin uniquement. */
export async function storageRoutes(app, { storage }) {
  const admin = { preHandler: app.requireRole('admin') };
  app.get('/api/system/storage/access', admin, async () => ({ sources: await storage.policies() }));
  app.put('/api/system/storage/access', {
    ...admin,
    schema: { body: { type: 'object', required: ['ref', 'operator', 'ai'], additionalProperties: false, properties: { ref: { type: 'string', maxLength: 200 }, operator: { enum: LEVELS }, ai: { enum: LEVELS }, serve: { enum: ['none', 'read'] } } } },
  }, async (req, reply) => {
    try {
      const r = await storage.setPolicy(req.body.ref, req.body);
      app.audit?.(req, 'storage.access.update', { target: { type: 'storage', id: r.ref }, meta: { operator: r.operator, ai: r.ai, serve: r.serve } });
      return r;
    } catch (e) {
      if (e.code !== 'NOT_FOUND') throw e;
      return reply.code(404).send({ error: 'NOT_FOUND' });
    }
  });
}
