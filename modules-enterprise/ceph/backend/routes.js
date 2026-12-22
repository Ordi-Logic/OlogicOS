import { createClient } from './client.js';
import { collect } from './collect.js';
import { stateOf, audit } from './state.js';
import * as O from './ops.js';
import { CephError } from './validate.js';

const STATUS = { invalid_input: 400, invalid_target: 400, invalid_request: 400, confirmation_required: 400, read_only: 403, FORBIDDEN: 403, NOT_FOUND: 404, AUTH: 502 };
const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };

export const toHttp = (e) => Object.assign(new Error(e.code ?? 'error'), { statusCode: STATUS[e.code] ?? 502 });

/** Garde unique des écritures : tout sauf `readOnlyMode === false` est traité comme lecture seule. */
export function assertWritable(inst) {
  if (inst.config?.readOnlyMode !== false) throw new CephError('read_only');
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const guard = (fn) => async (req, reply) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
    try { return await fn(inst, req, reply); } catch (e) { if (e.code) throw toHttp(e); throw e; }
  };

  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, readOnlyMode: inst.config?.readOnlyMode !== false, snapshot: stateOf(inst.id).snapshot };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });
  router.post('/test-connection', { ...act }, async (req) => {
    const id = req.body?.instanceId;
    if (typeof id !== 'string') throw Object.assign(new Error('instanceId requis'), { statusCode: 400 });
    const inst = await getInstance(id);
    try { await createClient(inst, ctx).get('api/health/minimal'); return { ok: true }; } catch (e) { return { ok: false, error: e.code ?? 'CONNECT' }; }
  });

  // Lectures à la demande : /instances/:id/r/:resource (authUsers réservé aux opérateurs/admins).
  router.get('/instances/:id/r/:resource', { schema: { params: { ...params, properties: { ...params.properties, resource: { type: 'string', maxLength: 32 } } } } },
    guard(async (inst, req) => {
      const res = req.params.resource;
      if (res === 'authUsers' && !['admin', 'operator'].includes(req.currentUser?.role)) throw new CephError('FORBIDDEN');
      return { items: await O.read(res, inst, ctx) };
    }));
  router.get('/instances/:id/rbd-snapshots', { schema: { params, querystring: { type: 'object', required: ['image'], properties: { image: { type: 'string', maxLength: 300 } } } } },
    guard(async (inst, req) => ({ items: await O.rbdSnapshots(inst, ctx, req.query.image) })));
  router.get('/instances/:id/cephfs/:fsId/clients', { schema: { params: { ...params, properties: { ...params.properties, fsId: { type: 'string', maxLength: 10 } } } } },
    guard(async (inst, req) => ({ items: await O.fsClients(inst, ctx, req.params.fsId) })));

  // Mutations : POST /instances/:id/actions/:action  { ...args }
  router.post('/instances/:id/actions/:action', { schema: { params: { ...params, properties: { ...params.properties, action: { type: 'string', maxLength: 40 } } } }, ...act },
    guard(async (inst, req) => {
      const name = req.params.action;
      if (!O.MUTATIONS[name]) throw new CephError('NOT_FOUND', 404);
      assertWritable(inst);
      const target = O.targetOf(name, req.body);
      try {
        const r = await O.mutate(name, inst, ctx, req.body);
        audit(ctx, inst, name, target, 'ok', userOf(req));
        return r;
      } catch (e) { audit(ctx, inst, name, target, e.code ?? 'error', userOf(req)); throw e; }
    }));
}
