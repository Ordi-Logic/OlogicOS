import { SwError } from './config.js';
import { volumeSummary } from './parse.js';

// Routes sous /api/modules/seaweedfs (JWT exigé par le cœur). Mutations : admin/operator + instance du module (404 sinon).
const idQ = { type: 'object', required: ['instanceId'], properties: { instanceId: { type: 'string', minLength: 1, maxLength: 64 } } };
const withId = (props = {}, required = []) => ({ type: 'object', required: ['instanceId', ...required], properties: { instanceId: { type: 'string', minLength: 1, maxLength: 64 }, ...props }, additionalProperties: false });

export async function createRoutes(ctx, runtime) {
  const { router } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };

  const guard = (fn) => async (req, reply) => {
    try { return await fn(req, reply); }
    catch (e) {
      if (e instanceof SwError) return reply.code(e.status).send({ error: e.code });
      ctx.logger?.warn?.({ route: req.routeOptions?.url }, 'Erreur SeaweedFS');
      return reply.code(500).send({ error: 'FAILED' });
    }
  };
  const cfgFor = async (id) => {
    let inst = null;
    try { inst = await ctx.getInstance(id); } catch { /* 404 */ }
    if (!inst) throw new SwError('NOT_FOUND', 404);
    return runtime.cfgOf(inst);
  };
  const inst = (req) => cfgFor(req.method === 'GET' || req.method === 'DELETE' ? req.query.instanceId : req.body.instanceId);

  router.post('/test-connection', { ...act, schema: { body: { type: 'object', required: ['masterUrl'], properties: { masterUrl: { type: 'string', maxLength: 300 } } } } }, guard(async (req) => {
    const { readConfig } = await import('./config.js');
    const { cfg, errors } = readConfig({ masterUrl: req.body.masterUrl });
    if (errors.length) throw new SwError('INVALID_CONFIG', 400);
    const snap = await runtime.snapshot(cfg);
    return { ok: snap.state !== 'down', nodes: snap.topology?.nodes.length ?? 0 };
  }));

  router.get('/status', { schema: { querystring: idQ } }, guard(async (req) => ({ instanceId: req.query.instanceId, ...(await runtime.snapshot(await inst(req))) })));
  router.get('/volumes', { schema: { querystring: idQ } }, guard(async (req) => {
    const v = await runtime.client.volumes(await inst(req));
    return { summary: volumeSummary(v), volumes: v.slice(0, 1000) };
  }));
  router.get('/buckets', { schema: { querystring: idQ } }, guard(async (req) => ({ buckets: await runtime.client.buckets(await inst(req)) })));
  router.get('/identities', { ...act, schema: { querystring: idQ } }, guard(async (req) => ({ identities: await runtime.ops.listIdentities(await inst(req)) })));

  router.post('/buckets', { ...act, schema: { body: withId({ name: { type: 'string', maxLength: 63 } }, ['name']) } }, guard(async (req) => runtime.ops.createBucket(await inst(req), req.body.name)));
  router.delete('/buckets/:name', { ...act, schema: { querystring: idQ, params: { type: 'object', properties: { name: { type: 'string', maxLength: 63 } } } } }, guard(async (req) => runtime.ops.deleteBucket(await inst(req), req.params.name)));
  /** Le secret n'est renvoyé qu'ici, une seule fois, à l'interface (jamais via MCP). */
  router.post('/identities', { ...act, schema: { body: withId({ name: { type: 'string', maxLength: 40 }, actions: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 10 } }, bucket: { type: 'string', maxLength: 63 } }, ['name']) } }, guard(async (req) => {
    const { instanceId: _i, ...a } = req.body;
    return runtime.ops.createIdentity(await inst(req), a);
  }));
  router.delete('/identities/:name', { ...act, schema: { querystring: idQ, params: { type: 'object', properties: { name: { type: 'string', maxLength: 40 } } } } }, guard(async (req) => runtime.ops.deleteIdentity(await inst(req), req.params.name)));
  router.post('/volumes/grow', { ...act, schema: { body: withId({ count: { type: 'integer' }, collection: { type: 'string', maxLength: 63 }, replication: { type: 'string', maxLength: 3 } }) } }, guard(async (req) => runtime.ops.grow(await inst(req), req.body)));
  router.post('/volumes/vacuum', { ...act, schema: { body: withId({ garbageThreshold: { type: 'number' } }) } }, guard(async (req) => runtime.ops.vacuum(await inst(req), req.body.garbageThreshold)));
  router.post('/volumes/replication', { ...act, schema: { body: withId({ volumeId: { type: 'integer' }, replication: { type: 'string', maxLength: 3 } }, ['volumeId', 'replication']) } }, guard(async (req) => runtime.ops.setReplication(await inst(req), req.body)));
  router.post('/file-manager-source', { ...act, schema: { body: withId({ bucket: { type: 'string', maxLength: 63 }, sourceName: { type: 'string', maxLength: 80 }, writable: { type: 'boolean' } }, ['bucket']) } }, guard(async (req) => runtime.ops.provisionFileManager(await inst(req), req.body, req.currentUser ?? null)));

  router.get('/ssh-targets', act, guard(async () => ({ targets: await runtime.installer.listTargets() })));
  router.get('/database-sources', { preHandler: router.requireRole('admin') }, guard(async () => ({ databases: await runtime.installer.listDatabases() })));
  router.post('/install', { preHandler: router.requireRole('admin'), schema: { body: { type: 'object', required: ['name', 'components'], properties: { name: { type: 'string', maxLength: 80 }, filerStore: { type: 'object', additionalProperties: false, required: ['instanceId'], properties: { instanceId: { type: 'string', maxLength: 80 }, database: { type: 'string', maxLength: 63 } } }, version: { type: 'string', maxLength: 10 }, replication: { type: 'string', maxLength: 3 }, volumeSizeLimitMB: { type: 'integer' }, components: { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['role', 'target', 'method'], properties: { role: { type: 'string', maxLength: 10 }, target: { type: 'string', maxLength: 80 }, method: { type: 'string', maxLength: 10 }, dataDir: { type: 'string', maxLength: 120 }, maxVolumes: { type: 'integer' } } } } }, additionalProperties: false } } },
    guard(async (req, reply) => reply.code(202).send(await runtime.installer.start(req.body, req.currentUser ?? null))));
  router.get('/install', { preHandler: router.requireRole('admin') }, guard(async () => ({ installs: runtime.installer.list() })));
  router.get('/install/:id', { preHandler: router.requireRole('admin'), schema: { params: { type: 'object', properties: { id: { type: 'string', maxLength: 64 } } } } }, guard(async (req) => runtime.installer.get(req.params.id) ?? Promise.reject(new SwError('NOT_FOUND', 404))));
}
