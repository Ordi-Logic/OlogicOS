import { performCheck, snapshot } from './check.js';
import { stateOf } from './state.js';

// Montées sous /api/modules/ping-monitor (JWT exigé par le cœur).
export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };

  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'existe pas ou n'appartient pas au module
    return { instanceId: inst.id, ...snapshot(inst.id) };
  });

  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: stateOf(inst.id).samples.slice(-req.query.limit) };
  });

  // Vérification immédiate : réservée aux rôles qui peuvent agir (un lecteur ne déclenche rien).
  router.post('/instances/:id/check', { schema: { params }, preHandler: router.requireRole('admin', 'operator') }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    return performCheck(inst, ctx);
  });
}
