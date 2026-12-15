import { publicDrivers, CATEGORIES } from './schema.js';

const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };

/** Administration des intégrations : TOUT exige le rôle admin côté serveur (sauf `options`, lecture sans config). */
/** Drivers de la fonctionnalité de licence `integrations-pro` (stockage distant). Notifications et courriel restent libres : les alertes ne dépendent jamais de l'édition. */
export const PRO_DRIVERS = new Set(['s3', 'google-drive', 'sftp']);

export async function integrationsRoutes(app, { service, license = null }) {
  const proBlocked = (reply, driver) => {
    if (!license || !PRO_DRIVERS.has(driver) || license.hasFeature('integrations-pro')) return null;
    return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', message: 'LICENSE_FEATURE_REQUIRED', feature: 'integrations-pro', edition: license.getStatus().edition });
  };
  const admin = { preHandler: app.requireRole('admin') };
  const reader = { preHandler: app.requireRole('admin', 'operator') };
  const audit = (req, action, id, outcome = 'success', meta) => app.audit?.(req, action, { target: id ? { type: 'integration', id } : undefined, outcome, meta });
  const fail = (reply, e) => {
    if (e.statusCode) return reply.code(e.statusCode).send({ error: e.code ?? 'bad_request', message: e.code ?? e.message, details: e.details ?? [] });
    throw e;
  };
  const category = { type: 'object', properties: { category: { enum: CATEGORIES } } };

  app.get('/api/system/integrations', { ...admin, schema: { querystring: category } }, async (req) => service.list({ category: req.query.category }));
  app.get('/api/system/integrations/drivers', admin, async () => publicDrivers());
  // Sélecteurs d'UI des modules (operator inclus) : aucune configuration, uniquement id/nom/driver/défaut.
  app.get('/api/system/integrations/options', { ...reader, schema: { querystring: category } }, async (req) => (await service.options({ category: req.query.category })).filter((o) => o.enabled));

  app.post('/api/system/integrations', { ...admin, schema: { body: { type: 'object', required: ['name', 'driver'] } } }, async (req, reply) => {
    const blocked = proBlocked(reply, req.body.driver); if (blocked) return blocked;
    try {
      const r = await service.create(req.body, req.currentUser);
      audit(req, 'integration.create', r.id, 'success', { driver: r.driver, category: r.category });
      return reply.code(201).send(r);
    } catch (e) { audit(req, 'integration.create', null, 'failure'); return fail(reply, e); }
  });
  app.patch('/api/system/integrations/:id', { ...admin, schema: { params: idParams, body: { type: 'object', minProperties: 1 } } }, async (req, reply) => {
    try { const r = await service.update(req.params.id, req.body); audit(req, 'integration.update', r.id); return r; }
    catch (e) { audit(req, 'integration.update', req.params.id, 'failure'); return fail(reply, e); }
  });
  app.delete('/api/system/integrations/:id', { ...admin, schema: { params: idParams } }, async (req, reply) => {
    try { await service.remove(req.params.id); audit(req, 'integration.delete', req.params.id); return reply.code(204).send(); }
    catch (e) { audit(req, 'integration.delete', req.params.id, 'failure'); return fail(reply, e); }
  });
  app.post('/api/system/integrations/:id/duplicate', { ...admin, schema: { params: idParams } }, async (req, reply) => {
    const blocked = proBlocked(reply, (await service.get(req.params.id).catch(() => null))?.driver); if (blocked) return blocked;
    try { const r = await service.duplicate(req.params.id); audit(req, 'integration.duplicate', r.id, 'success', { from: req.params.id }); return reply.code(201).send(r); }
    catch (e) { return fail(reply, e); }
  });
  app.post('/api/system/integrations/:id/default', { ...admin, schema: { params: idParams } }, async (req, reply) => {
    try { const r = await service.setDefault(req.params.id); audit(req, 'integration.default', r.id); return r; } catch (e) { return fail(reply, e); }
  });
  app.post('/api/system/integrations/:id/test', { ...admin, schema: { params: idParams }, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      await service.get(req.params.id); // 404 propre
      const r = await service.test(req.params.id, { userEmail: req.currentUser?.email });
      audit(req, 'integration.test', req.params.id, r.ok ? 'success' : 'failure', { code: r.code });
      return r;
    } catch (e) { return fail(reply, e); }
  });
}
