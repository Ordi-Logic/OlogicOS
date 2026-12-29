import { LicenseError } from '../licensing/errors.js';

/**
 * Licence & édition. Lecture : tout utilisateur authentifié (le hook JWT global protège la route). Écriture : admin, auditée
 * sans jamais journaliser la clé. Erreurs : codes génériques uniquement.
 */
export async function licenseRoutes(app, { license, checkin = null }) {
  const admin = { preHandler: app.requireRole('admin') };
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  /** Vue publique : jamais la clé complète ; identité de l'instance jointe quand elle est disponible. */
  const publicView = async (st) => ({ ...st, ...(await checkin?.info().catch(() => null)) });

  /** Garde de fonctionnalité réservée : `preHandler: app.requireFeature('auto-updater')` → 402 LICENSE_FEATURE_REQUIRED. */
  app.decorate('requireFeature', (feature) => async (_req, reply) => {
    if (license.hasFeature(feature)) return;
    return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', message: 'LICENSE_FEATURE_REQUIRED', feature, edition: license.getStatus().edition });
  });

  app.get('/api/system/license', async () => {
    await license.refreshCount().catch(() => {});
    return publicView(license.getStatus());
  });

  app.post('/api/system/license/activate', {
    ...admin,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['key'], additionalProperties: false, properties: { key: { type: 'string', minLength: 1, maxLength: 4096 } } } },
  }, async (req, reply) => {
    try {
      const st = await license.activate(req.body.key, req.currentUser);
      audit(req, 'license.activate', { target: { type: 'license', id: st.licenseId }, meta: { tier: st.licensedTier, state: st.state } });
      return publicView(st);
    } catch (e) {
      if (e instanceof LicenseError) {
        audit(req, 'license.activate', { outcome: 'failure', meta: { reason: e.code } });
        return reply.code(e.statusCode).send({ error: e.code, message: e.code });
      }
      app.log.error({ err: e.message }, 'Activation de licence en erreur');
      return reply.code(500).send({ error: 'LICENSE_ERROR', message: 'LICENSE_ERROR' });
    }
  });

  app.delete('/api/system/license', admin, async (req) => {
    const st = await license.deactivate();
    audit(req, 'license.deactivate', { target: { type: 'license' } });
    return publicView(st);
  });
}
