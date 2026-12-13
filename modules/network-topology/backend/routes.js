import { resolveNode, neighbors, tracePath, summarize, filterGraph } from './graph.js';
import { validateLayout } from './validate.js';
import { layoutScope } from './state.js';

const httpError = (statusCode, error, details) => Object.assign(new Error(error), { statusCode, details });
const csv = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 12);
const q1 = (max = 128) => ({ type: 'string', maxLength: max });

export async function createRoutes(ctx, { engine, store }) {
  const { router } = ctx;
  const operate = { preHandler: router.requireRole('admin', 'operator') };

  router.get('/graph', { schema: { querystring: { type: 'object', properties: { vlan: q1(8), hide: q1(80), hideWifi: { type: 'boolean' } } } } }, async (req) => {
    const g = await engine.get();
    const f = filterGraph(g, { vlan: req.query.vlan || null, hideRoles: csv(req.query.hide), hideWifi: !!req.query.hideWifi });
    return { ...f, vlans: [...new Set(g.edges.flatMap((e) => e.vlans.map(String)))].sort((a, b) => Number(a) - Number(b)), summary: summarize(g) };
  });
  router.get('/summary', async () => ({ ...summarize(await engine.get()) }));
  router.post('/rebuild', operate, async (req) => {
    const g = await engine.build({});
    await store.audit(req.user?.id, 'rebuild', null, 'ok');
    return { nodes: g.nodes.length, edges: g.edges.length, builtAt: g.builtAt };
  });
  router.get('/search', { schema: { querystring: { type: 'object', required: ['q'], properties: { q: q1() } } } }, async (req) => {
    const g = await engine.get(); const r = resolveNode(g, req.query.q);
    if (!r.node) return { found: false, error: r.error, candidates: r.candidates ?? [] };
    const p = tracePath(g, r.node.key, null);
    return { found: true, node: r.node.key, path: p.hops?.map((h) => h.node) ?? [], pathEdges: p.hops ? p.hops.slice(1).map((h, i) => [p.hops[i].node, h.node]) : [] };
  });
  router.get('/path', { schema: { querystring: { type: 'object', required: ['from'], properties: { from: q1(), to: q1() } } } }, async (req) => {
    const g = await engine.get(); const a = resolveNode(g, req.query.from);
    if (!a.node) throw httpError(404, a.error);
    let to = null; if (req.query.to) { const b = resolveNode(g, req.query.to); if (!b.node) throw httpError(404, b.error); to = b.node.key; }
    const p = tracePath(g, a.node.key, to); if (p.error) throw httpError(404, p.error); return p;
  });
  router.get('/nodes/:key/neighbors', { schema: { params: { type: 'object', required: ['key'], properties: { key: q1(96) } } } }, async (req) => {
    const n = neighbors(await engine.get(), req.params.key); if (!n) throw httpError(404, 'NODE_NOT_FOUND'); return n;
  });
  // Layout : global (admin/operator écrit) ; `scope=user` = positions personnelles.
  router.get('/layout', { schema: { querystring: { type: 'object', properties: { scope: { enum: ['global', 'user'] } } } } }, async (req) => store.getLayout(layoutScope(req.user, req.query.scope)));
  router.put('/layout', { ...operate, bodyLimit: 524_288, schema: { querystring: { type: 'object', properties: { scope: { enum: ['global', 'user'] } } } } }, async (req) => {
    const { errors, layout } = validateLayout(req.body);
    if (errors.length) throw httpError(400, 'invalid_layout', errors.slice(0, 20));
    const saved = await store.saveLayout(layoutScope(req.user, req.query.scope), layout, Number(req.body.rev) || 0);
    if (!saved) throw httpError(409, 'layout_conflict');
    await store.audit(req.user?.id, 'layout.save', req.query.scope ?? 'global', 'ok');
    ctx.events.emit('network-topology.layout-saved', { scope: req.query.scope ?? 'global' }, {});
    return saved;
  });
}
