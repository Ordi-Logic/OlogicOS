import { readConfig, cleanRel, SOURCE_RE } from './config.js';
import { RANGE_KEYS } from './runtime.js';

// Routes montées sous /api/modules/nfs-server (JWT exigé par le cœur). Mutations : admin/operator + instance du module (404 sinon).
const NODE = /^[A-Za-z0-9_-]{0,64}$/;
const idParams = { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 64 } } } };

export async function createRoutes(ctx, runtime) {
  const { router } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const role = (req) => req.currentUser?.role;

  /** Instance du module (déchiffrée) ou 404. */
  const instanceOf = async (id, reply) => {
    try { const inst = await ctx.getInstance(id); if (inst) return inst; } catch { /* 404 */ }
    reply.code(404).send({ error: 'NOT_FOUND' });
    return null;
  };

  /** Sources partageables depuis un nœud : celles dont le plafond « Serveurs de fichiers » n'est pas `none`. */
  router.get('/sources', { ...act, schema: { querystring: { type: 'object', properties: { node: { type: 'string', maxLength: 64 } }, additionalProperties: false } } }, async (req, reply) => {
    const node = req.query.node ?? '';
    if (!NODE.test(node)) return reply.code(400).send({ error: 'INVALID_INPUT' });
    return { sources: (await ctx.storage.list({ share: true, node: node || null })).map((s) => ({ ref: s.ref, name: s.name, type: s.type, kind: s.kind, access: s.access })) };
  });

  /** Sous-dossiers d'un dossier d'une source (sélecteur du dossier racine d'un export). Dossiers seulement, chemin sans `..`. */
  router.get('/browse', {
    ...act, schema: { querystring: { type: 'object', required: ['source'], properties: { source: { type: 'string', maxLength: 80 }, node: { type: 'string', maxLength: 64 }, path: { type: 'string', maxLength: 1024 } }, additionalProperties: false } },
  }, async (req, reply) => {
    const { source, node = '', path = '' } = req.query;
    const rel = cleanRel(path);
    if (!NODE.test(node) || !SOURCE_RE.test(source) || rel === null) return reply.code(400).send({ error: 'INVALID_INPUT' });
    let h;
    try {
      h = await ctx.storage.open({ share: true, node: node || null }, source);
      const dirs = (await h.listAll(rel)).filter((e) => e.type === 'dir').map((e) => e.name).sort((a, b) => a.localeCompare(b));
      return { path: rel, dirs: dirs.slice(0, 500) };
    } catch { return reply.code(502).send({ error: 'UNREACHABLE' }); } finally { try { await h?.close?.(); } catch { /* ignoré */ } }
  });

  router.get('/instances/:id/status', { ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    // Lecture seule pour tous les rôles : un viewer ne déclenche jamais l'ouverture d'un port (c'est le job `sync`).
    const st = runtime.get(inst.id) ?? (['admin', 'operator'].includes(role(req)) ? await runtime.apply(inst) : null);
    if (!st) return { instanceId: String(inst.id), name: inst.name, node: null, state: 'unknown', issues: [], errors: [], port: null, listening: false, exports: [], connections: 0 };
    await runtime.health(st);
    return runtime.status(st);
  });

  /** Exports tels que les voit un client (jamais d'identifiant de compte ni d'IP). */
  router.get('/instances/:id/exports', { ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const st = runtime.get(inst.id) ?? (['admin', 'operator'].includes(role(req)) ? await runtime.apply(inst) : null);
    return { exports: st ? runtime.exportsView(st) : [] };
  });

  /** Correspondances uid/gid → comptes OlogicOS et état de chaque compte (lecture seule, admin). */
  router.get('/instances/:id/idmap-status', { ...admin, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const st = runtime.get(inst.id) ?? await runtime.apply(inst);
    return { idmap: runtime.idmapView(st) };
  });

  // Points d'entrée par nœud (placement multi-nœuds) pour un répartiteur externe.
  router.get('/instances/:id/endpoints', { ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const nodes = inst.placement?.nodes?.length ? inst.placement.nodes : [inst.satelliteId ?? null];
    const cfg = inst.config ?? {};
    return {
      instanceId: String(inst.id), mode: inst.placement?.mode ?? 'single',
      nodes: nodes.map((n) => ({ node: n ?? 'master', active: inst.placement?.mode === 'failover' ? (inst.satelliteId ?? null) === n : true, port: Number(cfg.port) || 2049, bindAddress: cfg.bindAddress || '0.0.0.0', state: inst.placementState?.[n ?? 'master'] ?? null })),
    };
  });

  router.get('/instances/:id/stats', { ...idParams, schema: { ...idParams, querystring: { type: 'object', properties: { range: { enum: RANGE_KEYS } }, additionalProperties: false } } }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    return runtime.stats(inst.id, { range: req.query.range ?? '24h' });
  });

  /** Journal d'accès : adresses IP réservées aux admins. */
  router.get('/instances/:id/logs', {
    ...act, schema: { ...idParams, querystring: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer', minimum: 1, maximum: 500 }, ok: { type: 'boolean' } } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const rows = await runtime.logs(inst.id, { limit: req.query.limit ?? 100, ok: req.query.ok });
    return { logs: rows.map(({ _id, instanceId, ip, ...r }) => (role(req) === 'admin' ? { ...r, ip } : r)) };
  });

  router.post('/instances/:id/apply', { ...act, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const st = await runtime.apply(inst);
    await runtime.health(st, { force: true });
    return runtime.status(st);
  });

  // --- validation d'une configuration non enregistrée ---------------------------------------------------------------
  router.post('/check-config', {
    ...act, schema: { body: { type: 'object', additionalProperties: false, required: ['config'], properties: { instanceId: { type: 'string', maxLength: 64 }, config: { type: 'object' }, node: { type: 'string', maxLength: 64 } } } },
  }, async (req, reply) => {
    const node = req.body.node ?? '';
    if (!NODE.test(node)) return reply.code(400).send({ error: 'INVALID_INPUT' });
    if (req.body.instanceId && !(await instanceOf(req.body.instanceId, reply))) return;
    const { cfg, errors } = readConfig(req.body.config);
    const problems = [...errors];
    if (!errors.length) {
      const id = req.body.instanceId ?? '__new__';
      try { ctx.listeners.validateTcp(id, { port: cfg.port, bindAddress: cfg.bindAddress, handler: () => {} }); } catch (e) { problems.push(typeof e?.code === 'string' ? e.code : 'INVALID'); }
      if (cfg.portmapPort > 0) try { ctx.listeners.validateTcp(`${id}:portmap`, { port: cfg.portmapPort, bindAddress: cfg.bindAddress, handler: () => {} }); } catch (e) { problems.push(typeof e?.code === 'string' ? e.code : 'INVALID'); }
      const sources = await ctx.storage.list({ share: true, node: node || null });
      for (const m of cfg.exports) {
        const s = sources.find((x) => x.ref === m.source);
        if (!s) problems.push('SOURCE_NOT_SHAREABLE');
        else if (m.access === 'write' && s.access !== 'write') problems.push('SOURCE_READ_ONLY');
      }
    }
    return { ok: problems.length === 0, problems: [...new Set(problems)] };
  });
}
