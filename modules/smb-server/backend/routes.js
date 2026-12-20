import { readConfig, cleanRel, parseAccounts, SOURCE_RE } from './config.js';
import { ntHash } from './smb/crypto.js';
import { RANGE_KEYS } from './runtime.js';

// Routes montées sous /api/modules/smb-server (JWT exigé par le cœur). Mutations : admin/operator + instance du module (404 sinon).
const NODE = /^[A-Za-z0-9_-]{0,64}$/;
const idParams = { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 64 } } } };

export async function createRoutes(ctx, runtime) {
  const { router } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const role = (req) => req.currentUser?.role;

  /** Instance du module (déchiffrée) ou 404. Jamais renvoyée telle quelle : elle contient les comptes. */
  const instanceOf = async (id, reply) => {
    try { const inst = await ctx.getInstance(id); if (inst) return inst; } catch { /* 404 */ }
    reply.code(404).send({ error: 'NOT_FOUND' });
    return null;
  };

  /** Sources partageables depuis un nœud : celles dont le plafond « Partage SMB » n'est pas `none`. */
  router.get('/sources', { ...act, schema: { querystring: { type: 'object', properties: { node: { type: 'string', maxLength: 64 } }, additionalProperties: false } } }, async (req, reply) => {
    const node = req.query.node ?? '';
    if (!NODE.test(node)) return reply.code(400).send({ error: 'INVALID_INPUT' });
    return { sources: (await ctx.storage.list({ share: true, node: node || null })).map((s) => ({ ref: s.ref, name: s.name, type: s.type, kind: s.kind, access: s.access })) };
  });

  /** Sous-dossiers d'un dossier d'une source (sélecteur du dossier racine d'un point de montage). Dossiers seulement, chemin sans `..`. */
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
    if (!st) return { instanceId: String(inst.id), name: inst.name, node: null, state: 'unknown', issues: [], errors: [], port: null, listening: false, mounts: [], connections: 0 };
    await runtime.health(st);
    return runtime.status(st);
  });

  /** Noms des comptes (jamais les mots de passe). */
  router.get('/instances/:id/accounts', { ...admin, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const { cfg } = readConfig(inst.config);
    return { accounts: cfg.accounts.map((a) => a.name) };
  });

  /**
   * Édition fine des comptes d'une instance sans jamais relire un mot de passe côté client :
   * `add` (lignes nom:motdepasse, ajout ou remplacement), `remove` (noms), `olo.set` ({ idUtilisateur: motdepasseSMB }), `olo.remove` (ids).
   */
  router.patch('/instances/:id/accounts', {
    ...admin, schema: { ...idParams, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
      add: { type: 'string', maxLength: 20000 },
      remove: { type: 'array', maxItems: 200, items: { type: 'string', maxLength: 64 } },
    } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const b = req.body;
    const { accounts: add, errors } = parseAccounts(b.add ?? '');
    if (errors.length) return reply.code(400).send({ error: 'INVALID_INPUT', details: errors });
    const map = new Map();
    for (const l of String(inst.config.accounts ?? '').split('\n').map((x) => x.replace(/\r$/, '')).filter((x) => x.trim())) { const i = l.indexOf(':'); if (i > 0) map.set(l.slice(0, i).trim().toLowerCase(), l); }
    for (const n of b.remove ?? []) map.delete(n.toLowerCase());
    for (const a of add) map.set(a.name.toLowerCase(), `${a.name}:${a.password}`);
    try { await ctx.instances.update(String(inst.id), { config: { accounts: map.size ? [...map.values()].join('\n') : null } }); } catch { return reply.code(400).send({ error: 'INVALID_INPUT' }); }
    return { accounts: [...map.values()].map((l) => l.slice(0, l.indexOf(':'))) };
  });

  // --- mot de passe SMB d'un compte OlogicOS (porté par la fiche de l'utilisateur, commun à tous les partages) -------------
  const pwBody = { body: { type: 'object', additionalProperties: false, required: ['password'], properties: { password: { type: 'string', minLength: 8, maxLength: 256, pattern: '^[^\\r\\n]+$' } } } };
  const meId = (req) => String(req.currentUser?.id ?? '');
  const setFor = async (id, password) => { await ctx.users.setNtHash(id, ntHash(password).toString('hex')); };
  router.get('/me/smb', async (req) => ({ set: !!(await ctx.users.getNtHash(meId(req))) }));
  router.put('/me/smb', { schema: pwBody }, async (req, reply) => {
    if (!meId(req)) return reply.code(401).send({ error: 'AUTH' });
    await setFor(meId(req), req.body.password); return { set: true };
  });
  router.delete('/me/smb', async (req) => { await ctx.users.clearNtHash(meId(req)); return { set: false }; });
  // Administration : définir ou retirer le mot de passe d'un autre compte, et savoir qui en a un (jamais la valeur).
  const uid = { params: { type: 'object', required: ['userId'], properties: { userId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } } } };
  router.put('/users/:userId/smb', { ...admin, schema: { ...uid, ...pwBody } }, async (req, reply) => {
    if (!(await ctx.users.resolve(req.params.userId))) return reply.code(404).send({ error: 'NOT_FOUND' });
    await setFor(req.params.userId, req.body.password); return { set: true };
  });
  router.delete('/users/:userId/smb', { ...admin, schema: uid }, async (req) => { await ctx.users.clearNtHash(req.params.userId); return { set: false }; });
  router.post('/users/smb-status', { ...admin, schema: { body: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', maxItems: 500, items: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } } } } } }, async (req) => {
    const out = {};
    for (const id of req.body.ids) out[id] = !!(await ctx.users.getNtHash(id));
    return { set: out };
  });

  // Points d'entrée par nœud (placement multi-nœuds) pour un répartiteur externe.
  router.get('/instances/:id/endpoints', { ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const nodes = inst.placement?.nodes?.length ? inst.placement.nodes : [inst.satelliteId ?? null];
    const cfg = inst.config ?? {};
    return {
      instanceId: String(inst.id), mode: inst.placement?.mode ?? 'single', share: String(cfg.shareName ?? 'share'),
      nodes: nodes.map((n) => ({ node: n ?? 'master', active: inst.placement?.mode === 'failover' ? (inst.satelliteId ?? null) === n : true, port: Number(cfg.port) || 445, bindAddress: cfg.bindAddress || '0.0.0.0', state: inst.placementState?.[n ?? 'master'] ?? null })),
    };
  });

  router.get('/instances/:id/stats', { ...idParams, schema: { ...idParams, querystring: { type: 'object', properties: { range: { enum: RANGE_KEYS } }, additionalProperties: false } } }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    return runtime.stats(inst.id, { range: req.query.range ?? '24h' });
  });

  /** Journal d'authentification : adresses IP réservées aux admins. */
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
    const cfgIn = { ...req.body.config };
    if (cfgIn.accounts === '********') delete cfgIn.accounts;
    if (req.body.instanceId) {
      const inst = await instanceOf(req.body.instanceId, reply); if (!inst) return;
      if (cfgIn.accounts === undefined && inst.config.accounts !== undefined) cfgIn.accounts = inst.config.accounts;
    }
    const { cfg, errors } = readConfig(cfgIn);
    const problems = [...errors];
    if (!errors.length) {
      if (!runtime.portShared(cfg, req.body.instanceId ?? '__new__')) try { ctx.listeners.validateTcp(req.body.instanceId ?? '__new__', { port: cfg.port, bindAddress: cfg.bindAddress, handler: () => {} }); } catch (e) { problems.push(typeof e?.code === 'string' ? e.code : 'INVALID'); }
      const sources = await ctx.storage.list({ share: true, node: node || null });
      for (const m of cfg.mounts) {
        const s = sources.find((x) => x.ref === m.source);
        if (!s) problems.push('SOURCE_NOT_SHAREABLE');
        else if (m.access === 'write' && s.access !== 'write') problems.push('SOURCE_READ_ONLY');
      }
    }
    return { ok: problems.length === 0, problems: [...new Set(problems)] };
  });
}
