import { SatelliteError } from './service.js';

/** Routes d'administration des maîtres (admin, auditées). La licence borne la désignation, jamais un relais déjà configuré. */
export async function mastersRoutes(app, { masters, license }) {
  const admin = { preHandler: app.requireRole('admin') };
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  const feature = async (_req, reply) => {
    const missing = ['satellites', 'cluster'].find((f) => !license.hasFeature(f));
    if (missing) return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', message: 'LICENSE_FEATURE_REQUIRED', feature: missing, edition: license.getStatus().edition });
  };
  const params = { type: 'object', properties: { id: { type: 'string', maxLength: 64 } } };
  const wrap = (action, fn) => async (req, reply) => {
    const target = { type: 'satellite', id: req.params?.id ?? req.body?.id ?? 'masters' };
    try { const r = await fn(req, reply); audit(req, action, { target }); return r; } catch (e) {
      if (!(e instanceof SatelliteError)) throw e;
      audit(req, action, { target, outcome: 'failure', meta: { reason: e.code } });
      return reply.code(e.statusCode).send({ error: e.code, message: e.code });
    }
  };

  app.get('/api/system/masters', admin, async () => ({ available: license.hasFeature('satellites') && license.hasFeature('cluster'), ...(await masters.view()) }));

  // `confirm` : l'administrateur accepte que la clé maître et l'accès à la base soient confiés à cette machine.
  app.put('/api/system/satellites/:id/master-role', {
    preHandler: [app.requireRole('admin'), feature],
    schema: { params, body: { type: 'object', required: ['confirm'], additionalProperties: false, properties: {
      confirm: { const: true }, priority: { type: 'integer', minimum: 1, maximum: 99 }, channelUrl: { type: 'string', maxLength: 300 }, mongoUri: { type: ['string', 'null'], maxLength: 2000 },
    } } },
  }, wrap('master.designate', (req) => masters.designate(req.params.id, req.body)));

  app.delete('/api/system/satellites/:id/master-role', { ...admin, schema: { params } }, wrap('master.remove', (req) => masters.remove(req.params.id)));

  app.post('/api/system/masters/promote', {
    ...admin, schema: { body: { type: 'object', required: ['id', 'confirm'], additionalProperties: false, properties: { id: { type: 'string', maxLength: 64 }, confirm: { const: true } } } },
  }, wrap('master.promote', async (req, reply) => { reply.code(202); return masters.promote(req.body.id); }));

  app.patch('/api/system/masters/settings', {
    ...admin, schema: { body: { type: 'object', minProperties: 1, additionalProperties: false, properties: { failback: { type: 'boolean' }, failbackDelaySeconds: { type: 'integer', minimum: 30, maximum: 86_400 } } } },
  }, wrap('master.settings', (req) => masters.setConfig(req.body)));
}
