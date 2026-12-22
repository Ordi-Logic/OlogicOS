import net from 'node:net';
import { readConfig, cleanRel, SOURCE_RE } from './config.js';
import { RANGE_KEYS } from './runtime.js';
import { templateById } from './templates/index.js';

// Routes montées sous /api/modules/tftp-server (JWT exigé par le cœur). Mutations : admin/operator + instance du module (404 sinon).
const NODE = /^[A-Za-z0-9_-]{0,64}$/;
const idParams = { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 64 } } } };
const TEMPLATE_IDS = ['netbootxyz', 'ipxe', 'pxelinux', 'grub', 'winpe'];

export async function createRoutes(ctx, runtime) {
  const { router } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const role = (req) => req.currentUser?.role;

  const instanceOf = async (id, reply) => {
    try { const inst = await ctx.getInstance(id); if (inst) return inst; } catch { /* 404 */ }
    reply.code(404).send({ error: 'NOT_FOUND' });
    return null;
  };

  /** Sources partageables depuis un nœud : celles dont le plafond « Partage de fichiers » n'est pas `none`. */
  router.get('/sources', { ...act, schema: { querystring: { type: 'object', properties: { node: { type: 'string', maxLength: 64 } }, additionalProperties: false } } }, async (req, reply) => {
    const node = req.query.node ?? '';
    if (!NODE.test(node)) return reply.code(400).send({ error: 'INVALID_INPUT' });
    return { sources: (await ctx.storage.list({ share: true, node: node || null })).map((s) => ({ ref: s.ref, name: s.name, type: s.type, kind: s.kind, access: s.access })) };
  });

  /** Sous-dossiers d'un dossier de la source (sélecteur du dossier racine). Dossiers seulement, chemin sans `..`. */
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

  router.get('/templates', async () => ({ templates: runtime.catalog() }));

  router.get('/instances/:id/status', { ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    // Lecture seule pour tous les rôles : un viewer ne déclenche jamais l'ouverture d'un port (c'est le job `sync`).
    const st = runtime.get(inst.id) ?? (['admin', 'operator'].includes(role(req)) ? await runtime.apply(inst) : null);
    if (!st) return { instanceId: String(inst.id), name: inst.name, node: null, state: 'unknown', issues: [], errors: [], port: null, listening: false, transfers: 0 };
    await runtime.health(st);
    return runtime.status(st);
  });

  router.get('/instances/:id/dhcp', {
    ...idParams, schema: { ...idParams, querystring: { type: 'object', additionalProperties: false, properties: { template: { enum: TEMPLATE_IDS }, serverIp: { type: 'string', maxLength: 45 } } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    if (req.query.serverIp && !net.isIPv4(req.query.serverIp)) return reply.code(400).send({ error: 'INVALID_INPUT' });
    const st = runtime.get(inst.id) ?? await runtime.apply(inst);
    return runtime.dhcp(st, { templateId: req.query.template, serverIp: req.query.serverIp });
  });

  router.get('/instances/:id/stats', { ...idParams, schema: { ...idParams, querystring: { type: 'object', properties: { range: { enum: RANGE_KEYS } }, additionalProperties: false } } }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    return runtime.stats(inst.id, { range: req.query.range ?? '24h' });
  });

  /** Journal des transferts : adresses IP réservées aux admins. */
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

  /** Déploie un modèle de boot dans la source (téléchargements officiels + fichiers générés). Nécessite un plafond de partage en écriture. */
  router.post('/instances/:id/deploy', {
    ...act, schema: { ...idParams, body: { type: 'object', additionalProperties: false, required: ['template'], properties: {
      template: { enum: TEMPLATE_IDS }, overwrite: { type: 'boolean' }, serverIp: { type: 'string', maxLength: 45 },
      expected: { type: 'object', maxProperties: 16, additionalProperties: { type: 'string', maxLength: 64 } },
    } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const b = req.body;
    if (!templateById(b.template) || (b.serverIp && !net.isIPv4(b.serverIp))) return reply.code(400).send({ error: 'INVALID_INPUT' });
    const st = runtime.get(inst.id) ?? await runtime.apply(inst);
    try { return await runtime.deploy(st, b.template, { overwrite: b.overwrite === true, expected: b.expected ?? {}, serverIpOverride: b.serverIp }); } catch (e) {
      const code = typeof e?.code === 'string' ? e.code : 'UNREACHABLE';
      return reply.code(code === 'SOURCE_READ_ONLY' || code === 'INVALID_CONFIG' ? 409 : 502).send({ error: code });
    }
  });

  // --- validation d'une configuration non enregistrée ---------------------------------------------------------------
  router.post('/check-config', {
    ...act, schema: { body: { type: 'object', additionalProperties: false, required: ['config'], properties: { instanceId: { type: 'string', maxLength: 64 }, config: { type: 'object' }, node: { type: 'string', maxLength: 64 } } } },
  }, async (req, reply) => {
    const node = req.body.node ?? '';
    if (!NODE.test(node)) return reply.code(400).send({ error: 'INVALID_INPUT' });
    if (req.body.instanceId) { const inst = await instanceOf(req.body.instanceId, reply); if (!inst) return; }
    const { cfg, errors } = readConfig(req.body.config);
    const problems = [...errors];
    if (!errors.length) {
      try { ctx.listeners.validateUdp(`${req.body.instanceId ?? '__new__'}`, { port: cfg.port, bindAddress: cfg.bindAddress, handler: () => {} }); } catch (e) { problems.push(typeof e?.code === 'string' ? e.code : 'INVALID'); }
      const s = (await ctx.storage.list({ share: true, node: node || null })).find((x) => x.ref === cfg.source);
      if (!s) problems.push('SOURCE_NOT_SHAREABLE');
      else if (!cfg.readOnly && s.access !== 'write') problems.push('SOURCE_READ_ONLY');
    }
    return { ok: problems.length === 0, problems: [...new Set(problems)] };
  });
}
