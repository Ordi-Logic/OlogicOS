import { randomBytes } from 'node:crypto';
import { readConfig } from './config.js';
import { hashPassword, newToken, signLink } from './auth.js';
import { generateSelfSigned } from './selfsigned.js';
import { RANGE_KEYS } from './runtime.js';
import { readDb } from './data-config.js';
import { createDbAccess, publicCode } from './db-access.js';
import { olData } from './tags/ol-data.js';
import { parseAttrs } from './tags/index.js';
import { TEMPLATE_IDS, listTemplates, downloadableTemplate, previewPage, LOGIN_HEADERS } from './login-templates.js';

// Routes montées sous /api/modules/web-server (JWT exigé par le cœur). Mutations : admin/operator + instance du module (404 sinon).
const NAME = /^[A-Za-z0-9._@-]{1,64}$/;
const NODE = /^[A-Za-z0-9_-]{0,64}$/;
const idParams = { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 64 } } } };

export async function createRoutes(ctx, runtime) {
  const { router } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const role = (req) => req.currentUser?.role;

  /** Instance du module (déchiffrée) ou 404. Jamais renvoyée telle quelle : elle contient la clé privée TLS. */
  const instanceOf = async (id, reply) => {
    try { const inst = await ctx.getInstance(id); if (inst) return inst; } catch { /* 404 */ }
    reply.code(404).send({ error: 'NOT_FOUND' });
    return null;
  };
  const db = (id) => ctx.db.forInstance(id);

  router.get('/sources', { ...act, schema: { querystring: { type: 'object', properties: { node: { type: 'string', maxLength: 64 } }, additionalProperties: false } } }, async (req, reply) => {
    const node = req.query.node ?? '';
    if (!NODE.test(node)) return reply.code(400).send({ error: 'INVALID_INPUT' });
    return { sources: (await ctx.storage.list({ serve: true, node: node || null })).map((s) => ({ ref: s.ref, name: s.name, type: s.type, kind: s.kind })) };
  });

  router.get('/instances/:id/status', { ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    // Lecture seule pour tous les rôles : un viewer ne déclenche jamais l'ouverture de ports (c'est le job `sync` qui s'en charge).
    const st = runtime.get(inst.id) ?? (['admin', 'operator'].includes(role(req)) ? await runtime.apply(inst) : null);
    if (!st) return { instanceId: String(inst.id), name: inst.name, node: null, state: 'unknown', issues: [], errors: [], hosts: [], isDefault: false, source: '', auth: null, http: null, https: null, certNotAfter: null, tlsDays: null, connections: 0 };
    await runtime.health(st);
    return runtime.status(st);
  });

  // Points d'entrée par nœud (placement multi-nœuds) : alimente un répartiteur de charge externe (DNS, HAProxy, keepalived…).
  router.get('/instances/:id/endpoints', { ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const nodes = inst.placement?.nodes?.length ? inst.placement.nodes : [inst.satelliteId ?? null];
    const cfg = inst.config ?? {};
    return {
      instanceId: String(inst.id), mode: inst.placement?.mode ?? 'single', hosts: String(cfg.hosts ?? ''),
      nodes: nodes.map((n) => ({ node: n ?? 'master', active: inst.placement?.mode === 'failover' ? (inst.satelliteId ?? null) === n : true, httpPort: cfg.httpPort ?? null, httpsPort: cfg.httpsPort ?? null, bindAddress: cfg.bindAddress || '0.0.0.0', state: inst.placementState?.[n ?? 'master'] ?? null })),
    };
  });

  router.get('/instances/:id/stats', { ...idParams, schema: { ...idParams, querystring: { type: 'object', properties: { range: { enum: RANGE_KEYS } }, additionalProperties: false } } }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    return runtime.stats(inst.id, { range: req.query.range ?? '24h', admin: role(req) === 'admin' });
  });

  router.get('/instances/:id/logs', {
    ...act, schema: { ...idParams, querystring: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer', minimum: 1, maximum: 500 }, status: { type: 'integer', minimum: 100, maximum: 599 }, ip: { type: 'string', maxLength: 64 }, path: { type: 'string', maxLength: 100 } } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const rows = await runtime.logs(inst.id, { limit: req.query.limit ?? 100, status: req.query.status, ip: req.query.ip, pathContains: req.query.path });
    return { logs: rows.map(({ _id, instanceId, ...r }) => r) };
  });

  router.post('/instances/:id/apply', { ...act, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const st = await runtime.apply(inst);
    await runtime.health(st, { force: true });
    return runtime.status(st);
  });

  router.post('/instances/:id/self-signed', { ...admin, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const st = await runtime.regenerateCert(inst);
    ctx.events.emit('web-server.operation', { action: 'self_signed', instanceId: String(inst.id) }, { instanceId: String(inst.id), persist: true });
    return runtime.status(st);
  });

  // --- comptes Basic ---------------------------------------------------------------------------------------------
  router.get('/instances/:id/users', { ...admin, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const rows = await db(inst.id).collection('users').find({}).sort({ name: 1 }).limit(500).toArray();
    return { users: rows.map((u) => ({ name: u.name, enabled: u.enabled !== false, createdAt: u.createdAt })) };
  });
  router.put('/instances/:id/users/:name', {
    ...admin, schema: { params: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string', maxLength: 64 }, name: { type: 'string', maxLength: 64 } } }, body: { type: 'object', required: ['password'], additionalProperties: false, properties: { password: { type: 'string', minLength: 8, maxLength: 256 }, enabled: { type: 'boolean' } } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    if (!NAME.test(req.params.name)) return reply.code(400).send({ error: 'INVALID_INPUT' });
    const name = req.params.name.toLowerCase();
    const { salt, hash } = await hashPassword(req.body.password);
    await db(inst.id).collection('users').updateOne({ name }, { $set: { name, salt, hash, enabled: req.body.enabled !== false, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
    { const r = runtime.get(inst.id); r?.okCache.clear(); r?.activeCache.clear(); }
    router.audit?.(req, 'web-server.user.set', { target: { type: 'web-server-user', id: name } });
    return { ok: true };
  });
  router.delete('/instances/:id/users/:name', { ...admin, schema: { params: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string', maxLength: 64 }, name: { type: 'string', maxLength: 64 } } } } }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    await db(inst.id).collection('users').deleteOne({ name: req.params.name.toLowerCase() });
    { const r = runtime.get(inst.id); r?.okCache.clear(); r?.activeCache.clear(); }
    router.audit?.(req, 'web-server.user.delete', { target: { type: 'web-server-user', id: req.params.name.toLowerCase() } });
    return { ok: true };
  });

  // --- jetons d'API ----------------------------------------------------------------------------------------------
  router.get('/instances/:id/tokens', { ...admin, ...idParams }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const rows = await db(inst.id).collection('tokens').find({}).sort({ createdAt: -1 }).limit(500).toArray();
    return { tokens: rows.map((t) => ({ id: t.tid, name: t.name, prefix: t.prefix, expiresAt: t.expiresAt ?? null, createdAt: t.createdAt })) };
  });
  router.post('/instances/:id/tokens', {
    ...admin, schema: { ...idParams, body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', minLength: 1, maxLength: 64 }, expiresInDays: { type: 'integer', minimum: 1, maximum: 3650 } } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const t = newToken();
    const expiresAt = req.body.expiresInDays ? new Date(Date.now() + req.body.expiresInDays * 86_400_000) : null;
    await db(inst.id).collection('tokens').insertOne({ tid: randomBytes(8).toString('hex'), name: req.body.name.trim(), hash: t.hash, prefix: t.prefix, expiresAt, createdAt: new Date() });
    router.audit?.(req, 'web-server.token.create', { target: { type: 'web-server-token', id: t.prefix } });
    return { token: t.token, prefix: t.prefix, expiresAt }; // affiché une seule fois ; seul le hachage est conservé
  });
  router.delete('/instances/:id/tokens/:tokenId', { ...admin, schema: { params: { type: 'object', required: ['id', 'tokenId'], properties: { id: { type: 'string', maxLength: 64 }, tokenId: { type: 'string', pattern: '^[a-f0-9]{16}$' } } } } }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    await db(inst.id).collection('tokens').deleteOne({ tid: req.params.tokenId });
    runtime.get(inst.id)?.tokenCache.clear();
    router.audit?.(req, 'web-server.token.delete', { target: { type: 'web-server-token', id: req.params.tokenId } });
    return { ok: true };
  });

  // --- liens signés ----------------------------------------------------------------------------------------------
  router.post('/instances/:id/signed-link', {
    ...act, schema: { ...idParams, body: { type: 'object', required: ['path'], additionalProperties: false, properties: { path: { type: 'string', maxLength: 1000 }, ttlSeconds: { type: 'integer', minimum: 60, maximum: 2592000 } } } },
  }, async (req, reply) => {
    const inst = await instanceOf(req.params.id, reply); if (!inst) return;
    const st = runtime.get(inst.id) ?? await runtime.apply(inst);
    const path = `/${req.body.path.split('/').filter((s) => s && s !== '.' && s !== '..').join('/')}`;
    const sig = signLink(await runtime.linkSecret(st), path, Math.floor(Date.now() / 1000) + (req.body.ttlSeconds ?? 3600));
    const c = st.cfg; const secure = !!c.httpsPort; const host = c.hosts.find((h) => !h.startsWith('*.')) ?? 'localhost';
    const port = secure ? c.httpsPort : c.httpPort; const defPort = secure ? 443 : 80;
    const q = `_olsig=${sig}`;
    return { url: `${secure ? 'https' : 'http'}://${host}${port === defPort ? '' : `:${port}`}${path.split('/').map(encodeURIComponent).join('/')}?${q}`, expiresAt: new Date(Number(sig.split('.')[0]) * 1000) };
  });

  // --- pages de connexion (mode formulaire) -----------------------------------------------------------------------
  router.get('/login-templates', act, async () => ({ templates: listTemplates() }));
  router.get('/login-templates/:tid/download', {
    ...act, schema: { params: { type: 'object', required: ['tid'], properties: { tid: { type: 'string', enum: TEMPLATE_IDS } } } },
  }, async (req, reply) => {
    const html = downloadableTemplate(req.params.tid);
    if (!html) return reply.code(404).send({ error: 'NOT_FOUND' });
    return reply.header('content-type', 'text/html; charset=utf-8').header('content-disposition', `attachment; filename="login-${req.params.tid}.html"`).header('x-content-type-options', 'nosniff').send(html);
  });
  // Aperçu d'une configuration non enregistrée : la page est rendue côté serveur avec des valeurs fictives (CSP stricte, affichée en iframe sandbox).
  router.post('/login-preview', {
    ...act, schema: { body: { type: 'object', additionalProperties: false, properties: { template: { type: 'string', maxLength: 16 }, html: { type: 'string', maxLength: 262144 }, title: { type: 'string', maxLength: 80 }, message: { type: 'string', maxLength: 200 }, lang: { type: 'string', enum: ['fr', 'en'] } } } },
  }, async (req, reply) => {
    const { cfg, errors } = readConfig({ source: 'x:x', httpPort: 1, authBasic: true, authMode: 'form', loginTemplate: req.body.template, loginCustomHtml: req.body.html, loginTitle: req.body.title, loginMessage: req.body.message });
    const bad = errors.find((e) => e.startsWith('LOGIN_'));
    if (bad) return reply.code(400).send({ error: 'INVALID_INPUT', details: [bad] });
    return reply.headers({ ...LOGIN_HEADERS }).send(previewPage(cfg, req.body.lang ?? 'fr'));
  });

  // --- validation d'une configuration non enregistrée -------------------------------------------------------------
  router.post('/check-config', {
    ...act, schema: { body: { type: 'object', additionalProperties: false, required: ['config'], properties: { instanceId: { type: 'string', maxLength: 64 }, config: { type: 'object' }, node: { type: 'string', maxLength: 64 } } } },
  }, async (req, reply) => {
    const node = req.body.node ?? '';
    if (!NODE.test(node)) return reply.code(400).send({ error: 'INVALID_INPUT' });
    const cfgIn = { ...req.body.config };
    for (const k of ['certificatePem', 'privateKeyPem', 'passphrase']) if (cfgIn[k] === '********') delete cfgIn[k];
    if (req.body.instanceId) {
      const inst = await instanceOf(req.body.instanceId, reply); if (!inst) return;
      for (const k of ['certificatePem', 'privateKeyPem', 'passphrase']) if (cfgIn[k] === undefined && inst.config[k] !== undefined) cfgIn[k] = inst.config[k];
    }
    const { cfg, errors } = readConfig(cfgIn);
    const problems = [...errors];
    if (!problems.length) {
      let cert;
      if (cfg.httpsPort) {
        if (cfg.tlsSource === 'selfsigned') cert = await generateSelfSigned({ hosts: cfg.hosts, days: 1 });
        else cert = { certificatePem: cfg.certificatePem, privateKeyPem: cfg.privateKeyPem, passphrase: cfg.passphrase };
      }
      try {
        ctx.listeners.validate(req.body.instanceId ?? '__new__', {
          hosts: cfg.hosts, isDefault: cfg.isDefault, bindAddress: cfg.bindAddress, trustedProxies: cfg.trustedProxies, handler: () => {},
          http: cfg.httpPort ? { port: cfg.httpPort } : undefined, https: cfg.httpsPort ? { port: cfg.httpsPort, certificate: cert } : undefined,
        });
      } catch (e) { problems.push(typeof e?.code === 'string' ? e.code : 'INVALID'); }
      const sources = await ctx.storage.list({ serve: true, node: node || null });
      if (!sources.some((s) => s.ref === cfg.source)) problems.push('SOURCE_NOT_PUBLISHABLE');
    }
    return { ok: problems.length === 0, problems };
  });

  // --- bases de données attachées (balises <ol-data> et API) : admin seulement, aucun secret renvoyé ---------------------------
  const dataAccess = createDbAccess({ ctx });
  const noDb = (reply) => (ctx.databases ? null : reply.code(409).send({ error: 'DB_UNAVAILABLE' }));
  router.get('/databases', { ...admin }, async (req, reply) => {
    if (noDb(reply)) return;
    return { databases: (await ctx.databases.list()).map((d) => ({ id: d.sourceInstanceId, name: d.name, engine: d.engine, module: d.sourceModule, host: d.host })) };
  });
  const dbBody = { type: 'object', required: ['dbInstanceId'], additionalProperties: false, properties: { dbInstanceId: { type: 'string', minLength: 1, maxLength: 80 }, database: { type: 'string', maxLength: 128 } } };
  router.post('/databases/introspect', { ...admin, schema: { body: dbBody } }, async (req, reply) => {
    if (noDb(reply)) return;
    try { return { tables: await dataAccess.introspect({ dbInstanceId: req.body.dbInstanceId, database: req.body.database || undefined, tables: [], maxRows: 20000, timeoutMs: 5000 }) }; } catch (e) { return reply.code(502).send({ error: publicCode(e) }); }
  });
  // Essai d'une balise avec une définition de base NON enregistrée (formulaire en cours) : mêmes validations que le serveur, 20 lignes max.
  router.post('/data/test', { ...admin, schema: { body: { type: 'object', required: ['db', 'tag'], additionalProperties: false, properties: { db: { type: 'object' }, tag: { type: 'string', maxLength: 2000 }, params: { type: 'object', additionalProperties: { type: 'string', maxLength: 200 } } } } } }, async (req, reply) => {
    if (noDb(reply)) return;
    const d = readDb({ ...req.body.db, alias: req.body.db.alias || 'draft' }, { needAlias: true });
    if (!d) return reply.code(400).send({ error: 'DATA_DATABASES' });
    const m = /^\s*<ol-data((?:\s+[A-Za-z][\w.:-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>(?:\s*<\/ol-data>)?\s*$/.exec(req.body.tag);
    if (!m) return reply.code(400).send({ error: 'TAG_INVALID' });
    const attrs = parseAttrs(m[1]);
    if (/^\d+$/.test(attrs.limit ?? '')) attrs.limit = String(Math.min(Number(attrs.limit), 20));
    const rc = { dbs: [{ ...d, maxRows: Math.min(d.maxRows, 20) }], access: dataAccess, query: new URLSearchParams(req.body.params ?? {}), segs: [], user: null };
    try { return { html: (await olData.render(attrs, rc)).html }; } catch (e) { return reply.code(400).send({ error: publicCode(e) }); }
  });
}
