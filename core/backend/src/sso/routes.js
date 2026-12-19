/**
 * `GET /api/sso/ticket?moduleId&instanceId&state` — appelée par la page `/sso` du portail une fois le visiteur connecté
 * (jeton d'accès Bearer : pas de risque CSRF). Retourne l'URL de retour du site, ticket à usage unique inclus.
 */
export async function ssoRoutes(app, { sso, registry }) {
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  app.get('/api/sso/ticket', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { querystring: { type: 'object', required: ['moduleId', 'instanceId', 'state'], additionalProperties: false, properties: {
      moduleId: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,31}$' }, instanceId: { type: 'string', minLength: 1, maxLength: 64 }, state: { type: 'string', minLength: 16, maxLength: 1500 },
    } } },
  }, async (req, reply) => {
    const { moduleId, instanceId, state } = req.query;
    if (registry?.get(moduleId)?.status !== 'loaded') return reply.code(404).send({ error: 'SSO_UNAVAILABLE' });
    try {
      const r = await sso.issue({ user: req.currentUser, moduleId, instanceId, state });
      audit(req, 'sso.ticket', { target: { type: 'module-instance', id: `${moduleId}:${instanceId}` } });
      return r;
    } catch (e) {
      if (e?.code === 'SSO_UNAVAILABLE') return reply.code(404).send({ error: 'SSO_UNAVAILABLE' });
      throw e;
    }
  });
}
