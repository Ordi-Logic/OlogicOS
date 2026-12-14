import { isValidTag } from '../updater/semver.js';

const adminOnly = (app) => ({ preHandler: app.requireRole('admin') });

/**
 * Mises à jour GitHub Releases — admin uniquement (appliqué côté serveur). Les erreurs ne portent que des codes génériques :
 * jamais d'URL, de jeton ni de sortie de commande.
 */
export async function updaterRoutes(app, { updater }) {
  const admin = adminOnly(app);
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  const fail = (reply, e) => {
    if (e.statusCode && e.code) return reply.code(e.statusCode).send({ error: e.code });
    app.log.error({ err: e.message }, 'Erreur du module de mise à jour');
    return reply.code(500).send({ error: 'UPDATER_ERROR' });
  };

  app.get('/api/system/updater/status', admin, async () => updater.status());

  app.post('/api/system/updater/check', { ...admin, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const s = await updater.check();
      audit(req, 'updater.check', { outcome: s.lastError ? 'failure' : 'success', meta: { reason: s.lastError ?? undefined } });
      return s;
    } catch (e) { return fail(reply, e); }
  });

  app.post('/api/system/updater/apply', {
    ...admin, config: { rateLimit: { max: 3, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', additionalProperties: false, properties: { targetTag: { type: 'string', maxLength: 60 } } } },
  }, async (req, reply) => {
    const targetTag = req.body?.targetTag;
    if (targetTag !== undefined && !isValidTag(targetTag)) return reply.code(400).send({ error: 'TAG_INVALID' });
    try {
      const r = await updater.apply({ targetTag, mode: 'manual', actor: req.currentUser?.email ?? null });
      audit(req, 'updater.apply', { target: { type: 'release', id: r.tag } });
      return reply.code(202).send(r);
    } catch (e) {
      audit(req, 'updater.apply', { outcome: 'failure', meta: { reason: e.code } });
      return fail(reply, e);
    }
  });

  app.get('/api/system/updater/history', {
    ...admin, schema: { querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 200 }, before: { type: 'string', maxLength: 40 } } } },
  }, async (req) => updater.history(req.query));
}
