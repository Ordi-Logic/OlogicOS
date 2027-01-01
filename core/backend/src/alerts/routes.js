import { canAccessModule } from '../auth/access.js';
import { canSee } from '../auth/ownership.js';

const id = { type: 'string', pattern: '^[0-9a-fA-F]{24}$|^[A-Za-z0-9_-]{1,40}$' };

/** Routes cœur : /api/instances/:id/alert-policies (lecture : tout rôle autorisé sur le module ; écriture : admin). */
export async function alertPolicyRoutes(app, { alerts, instances }) {
  const admin = { preHandler: app.requireRole('admin') };
  const guard = async (req, reply) => {
    const inst = await instances.findById(req.params.id).catch(() => null);
    if (!inst || !canAccessModule(req.currentUser, inst.moduleId) || !canSee(req.currentUser, inst)) { reply.code(404).send({ error: 'not_found' }); return null; }
    return inst;
  };
  const params = { type: 'object', properties: { id } };

  app.get('/api/instances/:id/alert-policies', { schema: { params } }, async (req, reply) => {
    if (!(await guard(req, reply))) return;
    return alerts.get(req.params.id);
  });
  app.put('/api/instances/:id/alert-policies', { ...admin, schema: { params, body: { type: 'object', required: ['alertPolicies'], properties: { alertPolicies: { type: 'object' } } } } }, async (req, reply) => {
    const inst = await guard(req, reply); if (!inst) return;
    const out = await alerts.replace(req.params.id, req.body.alertPolicies);
    app.audit?.(req, 'instance.alert_policies.update', { meta: { instanceId: req.params.id, moduleId: inst.moduleId, rules: Object.keys(out.alertPolicies).length } });
    return out;
  });
  app.post('/api/instances/:id/alert-policies/reset', { ...admin, schema: { params } }, async (req, reply) => {
    const inst = await guard(req, reply); if (!inst) return;
    const out = await alerts.replace(req.params.id, {});
    app.audit?.(req, 'instance.alert_policies.reset', { meta: { instanceId: req.params.id, moduleId: inst.moduleId } });
    return out;
  });
}
