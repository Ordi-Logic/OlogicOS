import { readConfig, cleanRel, parseAccounts, parseAccountKeys, SOURCE_RE } from './config.js';
import { RANGE_KEYS } from './runtime.js';

// Routes montées sous /api/modules/sftp-server (JWT exigé par le cœur). Mutations : admin/operator + instance du module (404 sinon).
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

  /** Sources partageables depuis un nœud : celles dont le plafond « Partage de fichiers » n'est pas `none`. */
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

  /** Comptes locaux : noms, présence d'un mot de passe, empreintes des clés publiques (jamais les mots de passe). */
  router.get('/instances/:id/accounts', { ...admin, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const { cfg } = readConfig(inst.config);
    const names = [...new Set([...cfg.accounts.map((a) => a.name), ...cfg.accountKeys.map((a) => a.name)])];
    return {
      accounts: names.map((n) => ({
        name: n, password: cfg.accounts.some((a) => a.name.toLowerCase() === n.toLowerCase()),
        keys: (cfg.accountKeys.find((a) => a.name.toLowerCase() === n.toLowerCase())?.keys ?? []).map((k) => ({ fingerprint: ctx.sshServer?.fingerprint(k) ?? null, comment: k.split(' ').slice(2).join(' ') })),
      })),
    };
  });

  /**
   * Édition fine des comptes sans jamais relire un mot de passe côté client :
   * `add` (lignes nom:motdepasse, ajout ou remplacement), `addKeys` (lignes `nom clé-publique`), `removeKeys` (noms : retire toutes leurs clés), `remove` (noms : compte entier).
   */
  router.patch('/instances/:id/accounts', {
    ...admin, schema: { ...idParams, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
      add: { type: 'string', maxLength: 20000 },
      addKeys: { type: 'string', maxLength: 60000 },
      remove: { type: 'array', maxItems: 200, items: { type: 'string', maxLength: 64 } },
      removeKeys: { type: 'array', maxItems: 200, items: { type: 'string', maxLength: 64 } },
    } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const b = req.body;
    const { accounts: add, errors } = parseAccounts(b.add ?? '');
    const { accountKeys: addKeys, errors: keyErrors } = parseAccountKeys(b.addKeys ?? '');
    const bad = [...errors, ...keyErrors];
    for (const a of addKeys) for (const k of a.keys) if (!ctx.sshServer?.parsePublicKey(k)) bad.push('ACCOUNT_KEY');
    if (bad.length) return reply.code(400).send({ error: 'INVALID_INPUT', details: [...new Set(bad)] });
    const pw = new Map();
    for (const l of String(inst.config.accounts ?? '').split('\n').map((x) => x.replace(/\r$/, '')).filter((x) => x.trim())) { const i = l.indexOf(':'); if (i > 0) pw.set(l.slice(0, i).trim().toLowerCase(), l); }
    const keys = new Map(); // nom → lignes complètes `nom clé`
    for (const l of String(inst.config.accountKeys ?? '').split('\n').map((x) => x.trim()).filter(Boolean)) { const n = l.slice(0, l.indexOf(' ')).toLowerCase(); keys.set(n, [...(keys.get(n) ?? []), l]); }
    for (const n of b.remove ?? []) { pw.delete(n.toLowerCase()); keys.delete(n.toLowerCase()); }
    for (const n of b.removeKeys ?? []) keys.delete(n.toLowerCase());
    for (const a of add) pw.set(a.name.toLowerCase(), `${a.name}:${a.password}`);
    for (const a of addKeys) { const n = a.name.toLowerCase(); const cur = keys.get(n) ?? []; for (const k of a.keys) { const line = `${a.name} ${ctx.sshServer.parsePublicKey(k).line}${k.split(' ').slice(2).join(' ') ? ` ${k.split(' ').slice(2).join(' ')}` : ''}`; if (!cur.some((x) => x.split(' ')[2] === line.split(' ')[2])) cur.push(line); } keys.set(n, cur); }
    try {
      await ctx.instances.update(String(inst.id), { config: { accounts: pw.size ? [...pw.values()].join('\n') : null, accountKeys: keys.size ? [...keys.values()].flat().join('\n') : null } });
    } catch { return reply.code(400).send({ error: 'INVALID_INPUT' }); }
    ctx.events.emit('sftp-server.operation', { action: 'accounts', instanceId: String(inst.id) }, { instanceId: String(inst.id), persist: true });
    return { accounts: [...new Set([...[...pw.values()].map((l) => l.slice(0, l.indexOf(':'))), ...[...keys.values()].map((l) => l[0].slice(0, l[0].indexOf(' ')))])] };
  });

  // Points d'entrée par nœud (placement multi-nœuds) pour un répartiteur externe.
  router.get('/instances/:id/endpoints', { ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const nodes = inst.placement?.nodes?.length ? inst.placement.nodes : [inst.satelliteId ?? null];
    const cfg = inst.config ?? {};
    return {
      instanceId: String(inst.id), mode: inst.placement?.mode ?? 'single',
      nodes: nodes.map((n) => ({ node: n ?? 'master', active: inst.placement?.mode === 'failover' ? (inst.satelliteId ?? null) === n : true, port: Number(cfg.port) || 2222, bindAddress: cfg.bindAddress || '0.0.0.0', state: inst.placementState?.[n ?? 'master'] ?? null })),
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

  /** Régénère la clé d'hôte générée de l'instance (admin) : les clients verront une empreinte différente ; les sessions ouvertes sont fermées. */
  router.post('/instances/:id/host-key', { ...admin, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    if (String(inst.config?.hostKeySource ?? 'generated') !== 'generated') return reply.code(400).send({ error: 'INVALID_INPUT' });
    const st = await runtime.regenerateHostKey(inst);
    ctx.events.emit('sftp-server.operation', { action: 'host_key_regenerated', instanceId: String(inst.id) }, { instanceId: String(inst.id), persist: true });
    return runtime.status(st);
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
    for (const k of ['accounts', 'hostKeyPem', 'hostKeyPassphrase']) if (cfgIn[k] === '********') delete cfgIn[k];
    if (req.body.instanceId) {
      const inst = await instanceOf(req.body.instanceId, reply); if (!inst) return;
      for (const k of ['accounts', 'hostKeyPem', 'hostKeyPassphrase']) if (cfgIn[k] === undefined && inst.config[k] !== undefined) cfgIn[k] = inst.config[k];
    }
    const { cfg, errors } = readConfig(cfgIn);
    const problems = [...errors];
    if (!errors.length) {
      const probe = req.body.instanceId ?? '__new__';
      try { ctx.listeners.validateTcp(probe, { port: cfg.port, bindAddress: cfg.bindAddress, handler: () => {} }); } catch (e) { problems.push(typeof e?.code === 'string' ? e.code : 'INVALID'); }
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
