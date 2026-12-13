import { collectMetrics, history, lastMetrics } from './collect.js';

export async function createRoutes({ router, getInstance }) {
  const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };

  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    let m = lastMetrics.get(inst.id);
    if (!m) { m = (await collectMetrics(inst)).metrics; lastMetrics.set(inst.id, m); }
    return { instanceId: inst.id, metrics: m };
  });

  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: history(inst.id, req.query.limit) };
  });
}
