import { restrictedSet } from '../auth/access.js';
import { canSee } from '../auth/ownership.js';

/**
 * Actions rapides de la vue mobile « Pocket » (`ui.pocket.quickActions` des manifestes).
 * Le client n'envoie que (moduleId, actionId) : le nom de l'outil et ses arguments viennent du manifeste, jamais du navigateur.
 * Réservé aux rôles admin/operator ; les outils `destructive` (ou actions `confirm`) exigent `confirmed: true`.
 * Les erreurs ne portent que des codes génériques ; l'audit MCP du runtime trace l'exécution (sans secret).
 */
export async function pocketRoutes(app, { registry, service, runtime }) {
  const operate = { preHandler: app.requireRole('admin', 'operator') };

  app.post('/api/pocket/actions', {
    ...operate,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['moduleId', 'actionId'], additionalProperties: false, properties: {
      moduleId: { type: 'string', maxLength: 64 }, actionId: { type: 'string', maxLength: 40 }, instanceId: { type: 'string', maxLength: 64 }, confirmed: { type: 'boolean' },
    } } },
  }, async (req, reply) => {
    const { moduleId, actionId, instanceId, confirmed } = req.body;
    const allowed = restrictedSet(req.currentUser);
    const entry = registry.get(moduleId);
    if (!entry || entry.status !== 'loaded' || (allowed && !allowed.has(moduleId))) return reply.code(404).send({ error: 'not_found' });
    const action = entry.manifest.ui?.pocket?.quickActions?.find((a) => a.id === actionId);
    if (!action) return reply.code(404).send({ error: 'not_found' });
    const tool = entry.manifest.mcp?.tools?.find((t) => t.name === action.tool);
    if (!tool) return reply.code(404).send({ error: 'not_found' });
    if ((action.confirm || tool.destructive === true) && confirmed !== true) return reply.code(409).send({ error: 'confirmation_required' });

    const instances = (await service.list({ moduleId })).filter((i) => i.enabled && canSee(req.currentUser, i));
    const target = instanceId ? instances.find((i) => i.id === instanceId) : instances[0];
    if (!target) return reply.code(404).send({ error: 'instance_not_found' });

    const principal = { name: `pocket:${String(req.currentUser._id ?? req.currentUser.id)}`, modules: allowed ? [...allowed] : ['*'], readOnly: false };
    const out = await runtime.callTool(principal, action.tool, { ...(action.args ?? {}), instanceId: target.id });
    app.audit?.(req, 'pocket.action', { target: { type: 'module', id: moduleId }, outcome: out.isError ? 'failure' : 'success', meta: { action: actionId } });
    if (!out.found) return reply.code(404).send({ error: 'not_found' });
    if (out.isError) return reply.code(502).send({ error: 'action_failed' });
    return { ok: true };
  });
}
