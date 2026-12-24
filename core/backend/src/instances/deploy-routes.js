import { DeployError } from '../deploy-common.js';
import { canAccessModule } from '../auth/access.js';

/** API de déploiement d'instances : /api/instances/deploy/* (rôles admin|operator, module autorisé, cible visible par l'appelant). */
export async function instanceDeployRoutes(app, { deployer }) {
  const writer = { preHandler: app.requireRole('admin', 'operator') };
  const audit = (req, action, extra) => app.audit?.(req, action, extra);
  const fail = (reply, e) => {
    if (e instanceof DeployError) return reply.code(e.statusCode).send({ error: e.code, message: e.code, ...(e.details ? { details: e.details } : {}) });
    throw e;
  };
  const moduleOk = (req, reply, moduleId) => (canAccessModule(req.currentUser, moduleId) && deployer.supports(moduleId) ? null : reply.code(404).send({ error: 'not_found' }));

  app.get('/api/instances/deploy/targets', { ...writer, schema: { querystring: { type: 'object', properties: { moduleId: { type: 'string', maxLength: 40 } } } } },
    async (req, reply) => {
      const m = req.query.moduleId;
      if (m && moduleOk(req, reply, m)) return reply.code(404).send({ error: 'not_found' });
      return { items: await deployer.targets({ user: req.currentUser, moduleId: m }), ...(m ? { methods: deployer.methods(m) } : {}) };
    });

  app.post('/api/instances/deploy', {
    ...writer,
    schema: { body: { type: 'object', required: ['moduleId', 'name', 'target', 'confirm'], additionalProperties: false, properties: {
      moduleId: { type: 'string', maxLength: 40 }, name: { type: 'string', minLength: 1, maxLength: 80 }, confirm: { const: true },
      visibility: { enum: ['private', 'shared'] }, method: { enum: ['docker', 'native'] }, params: { type: 'object', maxProperties: 20 },
      lxc: { type: 'object', required: ['node', 'ostemplate', 'storage', 'bridge', 'password'], additionalProperties: false, properties: {
        node: { type: 'string', maxLength: 64 }, ostemplate: { type: 'string', maxLength: 200 }, storage: { type: 'string', maxLength: 64 }, bridge: { type: 'string', maxLength: 32 },
        password: { type: 'string', minLength: 8, maxLength: 128 }, hostname: { type: 'string', maxLength: 63 }, vmid: { type: 'integer', minimum: 100, maximum: 999999999 },
        cores: { type: 'integer', minimum: 1, maximum: 128 }, memory: { type: 'integer', minimum: 128, maximum: 1048576 }, diskGiB: { type: 'integer', minimum: 1, maximum: 4096 },
        vlan: { type: 'integer', minimum: 1, maximum: 4094 }, ip: { type: 'string', maxLength: 18 }, gw: { type: 'string', maxLength: 15 },
      } },
      target: { type: 'object', required: ['kind', 'instanceId'], additionalProperties: false, properties: { kind: { enum: ['ssh', 'docker', 'lxc'] }, instanceId: { type: 'string', maxLength: 64 } } },
    } } },
  }, async (req, reply) => {
    const b = req.body;
    const denied = moduleOk(req, reply, b.moduleId); if (denied) return denied;
    try {
      const r = await deployer.start({ moduleId: b.moduleId, name: b.name, target: b.target, params: b.params, method: b.method, visibility: b.visibility, lxc: b.lxc, user: req.currentUser });
      // Jamais de paramètre ni de secret dans l'audit.
      audit(req, 'instance.deploy', { target: { type: 'instance-deployment', id: r.deploymentId }, meta: { moduleId: b.moduleId, name: b.name, kind: b.target.kind, method: b.method ?? null, instanceId: b.target.instanceId } });
      return reply.code(202).send({ deploymentId: r.deploymentId });
    } catch (e) { return fail(reply, e); }
  });

  app.get('/api/instances/deploy/lxc/:instanceId/options', { ...writer, schema: {
    params: { type: 'object', properties: { instanceId: { type: 'string', maxLength: 64 } } },
    querystring: { type: 'object', properties: { node: { type: 'string', maxLength: 64 } } },
  } }, async (req, reply) => {
    try { return await deployer.lxcOptions(req.params.instanceId, { user: req.currentUser, node: req.query.node }); } catch (e) { return fail(reply, e); }
  });

  app.get('/api/instances/deploy', writer, async (req) => ({ items: deployer.list({ user: req.currentUser }) }));
  app.get('/api/instances/deploy/:id', writer, async (req, reply) => deployer.get(req.params.id, { user: req.currentUser }) ?? reply.code(404).send({ error: 'not_found' }));

  app.post('/api/instances/deploy/:id/cleanup', writer, async (req, reply) => {
    try {
      const v = await deployer.cleanup(req.params.id, { user: req.currentUser });
      audit(req, 'instance.deploy.cleanup', { target: { type: 'instance-deployment', id: req.params.id } });
      return v;
    } catch (e) { return fail(reply, e); }
  });
}
