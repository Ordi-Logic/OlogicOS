import { CatalogError } from './store.js';

const str = (maxLength, extra = {}) => ({ type: 'string', maxLength, ...extra });
const obj = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const text = obj({ fr: str(300), en: str(300) });
const RID = { type: 'string', pattern: '^(module|builtin):[a-z][a-z0-9-]{1,31}$|^custom:[0-9a-f-]{36}$' };
const recipeBody = { name: obj({ fr: str(80), en: str(80) }), description: text, icon: str(40, { pattern: '^[A-Za-z0-9-]*$' }), category: str(40), moduleId: { type: ['string', 'null'], pattern: '^[a-z][a-z0-9-]{1,31}$' }, status: { enum: ['draft', 'published'] }, recipe: { type: 'object' } };
const LXC = obj({
  node: str(64), ostemplate: str(200), storage: str(64), bridge: str(32), password: str(128, { minLength: 8 }), hostname: str(63), vmid: { type: 'integer', minimum: 100, maximum: 999999999 },
  cores: { type: 'integer', minimum: 1, maximum: 128 }, memory: { type: 'integer', minimum: 128, maximum: 1048576 }, diskGiB: { type: 'integer', minimum: 1, maximum: 4096 },
  vlan: { type: 'integer', minimum: 1, maximum: 4094 }, ip: str(18), gw: str(15),
}, ['node', 'ostemplate', 'storage', 'bridge', 'password']);
const deployBody = obj({
  recipeId: RID, rev: { type: ['integer', 'null'] }, name: str(80, { minLength: 1 }), confirm: { const: true }, visibility: { enum: ['private', 'shared'] }, createInstance: { type: 'boolean' },
  method: { enum: ['docker', 'compose', 'native', 'windows'] }, params: { type: 'object', maxProperties: 20 }, lxc: LXC,
  target: obj({ kind: { enum: ['docker', 'ssh', 'lxc', 'windows'] }, instanceId: str(64) }, ['kind', 'instanceId']),
}, ['recipeId', 'name', 'target', 'confirm']);

/** Lecture : tout compte connecté (recettes publiées). Déployer : admin, opérateur. Écrire une recette : admin (elle s'exécute en root). */
export async function createRoutes({ router, logger, deployments }, { catalog, service, store }) {
  const writer = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const params = obj({ id: RID }, ['id']); const runParams = obj({ id: str(64) }, ['id']);
  const by = (req) => req.currentUser?.email ?? null;
  const audit = (req, action, id, meta) => router.audit?.(req, action, { target: { type: 'app-recipe', id }, meta });
  const run = (fn) => async (req, reply) => {
    try { return await fn(req, reply); } catch (e) {
      // CatalogError et erreurs du moteur : codes génériques, sans message interne.
      if (e.statusCode && e.code) return reply.code(e.statusCode).send({ error: e.code, ...(e.details ? { details: e.details } : {}) });
      logger.error({ err: e.message }, 'Erreur du catalogue d\'applications');
      return reply.code(500).send({ error: 'CATALOG_ERROR' });
    }
  };
  const customId = (id) => { const m = /^custom:(.+)$/.exec(id); if (!m) throw new CatalogError('RECIPE_READONLY', 409); return m[1]; };

  router.get('/recipes', {}, run(async (req) => ({ items: (await catalog.list(req.currentUser)).map(({ recipe: _r, ...e }) => e) })));
  router.get('/recipes/:id', { schema: { params } }, run((req) => catalog.get(req.params.id, req.currentUser)));
  // Champs d'instance des modules chargés, pour l'éditeur.
  router.get('/modules', admin, run(async () => ({ items: deployments.modules().map((id) => { const m = deployments.module(id); return { moduleId: id, name: m.name, icon: m.icon, singleton: m.singleton, fields: m.fields }; }).filter((m) => m.fields.length) })));

  router.post('/recipes/validate', { ...admin, schema: { body: obj({ moduleId: recipeBody.moduleId, recipe: recipeBody.recipe }, ['recipe']) } }, run(async (req) => { const { recipe: _r, ...v } = catalog.validate(req.body); return v; }));
  router.post('/recipes', { ...admin, schema: { body: obj(recipeBody, ['name', 'recipe']) } }, run(async (req, reply) => {
    const r = await store.createRecipe(catalog.prepare(req.body), by(req));
    audit(req, 'app.recipe.create', r.id, { name: r.name.fr, status: r.status });
    return reply.code(201).send(catalog.customEntry(r));
  }));
  router.put('/recipes/:id', { ...admin, schema: { params, body: obj({ ...recipeBody, rev: { type: 'integer' } }, ['name', 'recipe', 'rev']) } }, run(async (req) => {
    const r = await store.updateRecipe(customId(req.params.id), req.body.rev, catalog.prepare(req.body), by(req));
    audit(req, 'app.recipe.update', r.id, { name: r.name.fr, status: r.status, rev: r.rev });
    return catalog.customEntry(r);
  }));
  router.post('/recipes/:id/duplicate', { ...admin, schema: { params } }, run(async (req, reply) => {
    const r = await catalog.duplicate(req.params.id, req.currentUser, by(req));
    audit(req, 'app.recipe.create', r.id, { name: r.name.fr, status: r.status, basedOn: req.params.id });
    return reply.code(201).send(catalog.customEntry(r));
  }));
  router.delete('/recipes/:id', { ...admin, schema: { params } }, run(async (req, reply) => {
    await store.removeRecipe(customId(req.params.id));
    audit(req, 'app.recipe.delete', req.params.id.slice(7));
    return reply.code(204).send();
  }));

  router.get('/targets', { ...writer, schema: { querystring: obj({ recipeId: RID }, ['recipeId']) } }, run(async (req) => ({ items: await deployments.targets({ user: req.currentUser, recipe: (await catalog.get(req.query.recipeId, req.currentUser)).recipe }) })));
  router.get('/lxc/:id/options', { ...writer, schema: { params: runParams, querystring: obj({ node: str(64) }) } }, run((req) => deployments.lxcOptions(req.params.id, { user: req.currentUser, node: req.query.node })));

  router.get('/deployments', writer, run(async (req) => ({ items: await service.list(req.currentUser) })));
  router.get('/deployments/:id', { ...writer, schema: { params: runParams } }, run((req) => service.get(req.params.id, req.currentUser)));
  router.post('/deployments', { ...writer, config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { body: deployBody } }, run(async (req, reply) => {
    const { confirm: _c, ...b } = req.body;
    const { deploymentId, entry } = await service.launch(b, req.currentUser);
    // Jamais de paramètre ni de secret dans l'audit.
    router.audit?.(req, 'app.deploy', { target: { type: 'app-deployment', id: deploymentId }, meta: { recipeId: entry.id, rev: entry.rev, name: b.name, kind: b.target.kind, instanceId: b.target.instanceId, method: b.method ?? null } });
    return reply.code(202).send({ deploymentId });
  }));
  router.post('/deployments/:id/cleanup', { ...writer, schema: { params: runParams } }, run(async (req) => {
    const v = await service.cleanup(req.params.id, req.currentUser);
    router.audit?.(req, 'app.deploy.cleanup', { target: { type: 'app-deployment', id: req.params.id } });
    return v;
  }));
}
