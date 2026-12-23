const ids = { type: 'array', maxItems: 60, uniqueItems: true, items: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,31}$' } };
const batch = { install: ids, update: ids, remove: ids };
const body = (extra = {}) => ({ type: 'object', additionalProperties: false, properties: { ...batch, ...extra } });
const expect = { type: 'object', additionalProperties: { type: 'string', pattern: '^[0-9a-f]{40}$' }, maxProperties: 5 };
const pick = (b) => ({ install: b?.install ?? [], update: b?.update ?? [], remove: b?.remove ?? [] });

/** Toutes les routes sont réservées aux administrateurs : installer un module revient à exécuter du code sur le serveur. Erreurs : codes génériques. */
export async function createRoutes({ router, moduleCatalog, logger }) {
  const preHandler = router.requireRole('admin');
  const limit = (max) => ({ rateLimit: { max, timeWindow: '1 minute' } });
  const run = (fn) => async (req, reply) => {
    try { return await fn(req, reply); } catch (e) {
      if (e.statusCode && e.code) return reply.code(e.statusCode).send({ error: e.code, ...(e.moduleId ? { moduleId: e.moduleId } : {}), ...(e.instances ? { instances: e.instances } : {}) });
      logger.error({ code: e.code, err: e.message }, 'Erreur du catalogue de modules');
      return reply.code(500).send({ error: 'CATALOG_ERROR' });
    }
  };

  router.get('/catalog', { preHandler }, run(() => moduleCatalog.list()));
  router.get('/status', { preHandler }, run(() => moduleCatalog.status()));
  router.get('/history', { preHandler, schema: { querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 } } } } }, run((req) => moduleCatalog.history(req.query)));
  router.post('/refresh', { preHandler, config: limit(5) }, run(async (req) => {
    const r = await moduleCatalog.refresh();
    router.audit?.(req, 'modules.refresh', { outcome: r.editions.some((e) => e.error) ? 'failure' : 'success' });
    return r;
  }));
  router.post('/plan', { preHandler, config: limit(60), schema: { body: body() } }, run((req) => moduleCatalog.plan(pick(req.body))));
  router.post('/apply', { preHandler, config: limit(5), schema: { body: body({ expect }) } }, run(async (req, reply) => {
    const b = pick(req.body);
    const meta = Object.fromEntries(Object.entries(b).filter(([, v]) => v.length).map(([k, v]) => [k, v.join(',').slice(0, 500)]));
    try {
      const r = await moduleCatalog.apply(b, { actor: req.currentUser?.email ?? null, expect: req.body?.expect ?? null });
      router.audit?.(req, 'modules.apply', { meta });
      return reply.code(202).send(r);
    } catch (e) { router.audit?.(req, 'modules.apply', { outcome: 'failure', meta: { ...meta, reason: e.code } }); throw e; }
  }));
}
