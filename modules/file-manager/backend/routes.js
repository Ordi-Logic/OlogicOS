// Routes montées sous /api/modules/file-manager. Réservées aux rôles admin et operator ; le droit par stockage est appliqué par ctx.storage.
import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';

const STATUS = { NOT_FOUND: 404, EXISTS: 409, NOT_EMPTY: 409, NOT_DIR: 400, IS_DIR: 400, INVALID_INPUT: 400, INVALID_TARGET: 400, FORBIDDEN: 403, READ_ONLY: 403, DISABLED: 409, NOT_CONFIGURED: 409, TOO_LARGE: 413, UNSUPPORTED: 422, QUOTA: 429, ABORTED: 409 };
const MASK = '********';
const SECRETS = ['password', 'privateKey', 'passphrase', 'secretAccessKey', 'mongoUri', 'serviceAccountJson'];
const TARGETS = ['transport', 'host', 'port', 'endpoint', 'tlsMode', 'allowSelfSigned', 'share', 'exportPath', 'folderId'];
const TICKET_TTL_MS = 60_000;

const str = (max = 4096) => ({ type: 'string', maxLength: max });
const storageProp = str(200);
const body = (required, properties) => ({ body: { type: 'object', required, additionalProperties: false, properties } });
const callerOf = (req) => ({ role: req.currentUser.role });
const userId = (req) => String(req.currentUser._id ?? req.currentUser.id);

export async function createRoutes(ctx, transfers) {
  const { router } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const tickets = new Map();

  // Le corps d'un téléversement est transmis en flux au pilote, jamais mis en mémoire.
  router.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  const send = (reply, e) => {
    if (!e?.code || typeof e.code !== 'string') throw e;
    const code = /^[A-Z_]+$/.test(e.code) ? e.code : 'FAILED';
    return reply.code(STATUS[code] ?? 502).send({ error: code, message: code });
  };
  const withStorage = async (req, reply, ref, opts, fn) => {
    let h = null;
    try { h = await ctx.storage.open(callerOf(req), ref, opts); return await fn(h); }
    catch (e) { return send(reply, e); }
    finally { await h?.close().catch(() => {}); }
  };
  const audit = (req, action, storage, path) => ctx.events.emit('file-manager.operation', { action, storage, path: String(path).slice(0, 500), by: userId(req) }, { persist: true });

  router.get('/storages', act, async (req) => ({ storages: await ctx.storage.list(callerOf(req)) }));

  router.get('/fs/list', { ...act, schema: { querystring: { type: 'object', required: ['storage'], properties: { storage: storageProp, path: str() } } } },
    (req, reply) => withStorage(req, reply, req.query.storage, {}, async (h) => ({ access: h.access, entries: await h.listAll(req.query.path ?? '') })));

  router.get('/fs/search', { ...act, schema: { querystring: { type: 'object', required: ['storage', 'query'], properties: { storage: storageProp, path: str(), query: { type: 'string', minLength: 1, maxLength: 255 } } } } },
    (req, reply) => withStorage(req, reply, req.query.storage, {}, (h) => h.search(req.query.path ?? '', req.query.query)));

  router.post('/fs/mkdir', { ...act, schema: body(['storage', 'path'], { storage: storageProp, path: str() }) },
    (req, reply) => withStorage(req, reply, req.body.storage, { write: true }, async (h) => {
      await h.mkdir(req.body.path);
      audit(req, 'mkdir', req.body.storage, req.body.path);
      return { ok: true };
    }));

  router.post('/fs/rename', { ...act, schema: body(['storage', 'from', 'to'], { storage: storageProp, from: str(), to: str() }) },
    (req, reply) => withStorage(req, reply, req.body.storage, { write: true }, async (h) => {
      await h.rename(req.body.from, req.body.to);
      audit(req, 'rename', req.body.storage, `${req.body.from} → ${req.body.to}`);
      return { ok: true };
    }));

  router.post('/fs/delete', { ...act, schema: body(['storage', 'paths'], { storage: storageProp, paths: { type: 'array', minItems: 1, maxItems: 1000, items: str() } }) },
    (req, reply) => withStorage(req, reply, req.body.storage, { write: true }, async (h) => {
      for (const p of req.body.paths) {
        await h.remove(p, { recursive: true });
        audit(req, 'delete', req.body.storage, p);
      }
      return { ok: true };
    }));

  router.post('/fs/upload', { ...act, schema: { querystring: { type: 'object', required: ['storage', 'path'], properties: { storage: storageProp, path: str(), overwrite: { type: 'boolean', default: false } } } } },
    async (req, reply) => {
      const raw = req.body;
      if (!raw || typeof raw.pipe !== 'function') return reply.code(415).send({ error: 'INVALID_INPUT', message: 'INVALID_INPUT' });
      // Le pilote lit un intermédiaire : s'il le détruit (erreur, conflit), la requête HTTP reste vivante et peut recevoir sa réponse.
      const stream = new PassThrough();
      stream.on('error', () => {});
      raw.pipe(stream);
      const ac = new AbortController();
      // Client parti avant la fin du corps : l'écriture est annulée, rien n'apparaît sous le nom final.
      const gone = () => { if (!raw.complete) ac.abort(); };
      reply.raw.once('close', gone);
      const size = Number(req.headers['content-length']);
      try {
        return await withStorage(req, reply, req.query.storage, { write: true }, async (h) => {
          await h.write(req.query.path, stream, { overwrite: req.query.overwrite, size: Number.isSafeInteger(size) ? size : null, signal: ac.signal });
          audit(req, 'upload', req.query.storage, req.query.path);
          return { ok: true };
        });
      } finally {
        reply.raw.off('close', gone);
        raw.unpipe(stream);
        stream.destroy();
        raw.resume(); // corps restant d'une requête refusée : lu et jeté, pour que la réponse parte
      }
    });

  // Téléchargement en deux temps : ticket authentifié, puis GET direct par le navigateur (pas de fichier entier en mémoire côté client).
  router.post('/fs/download-ticket', { ...act, schema: body(['storage', 'path'], { storage: storageProp, path: str() }) },
    (req, reply) => withStorage(req, reply, req.body.storage, {}, async (h) => {
      if ((await h.stat(req.body.path)).type !== 'file') throw Object.assign(new Error('IS_DIR'), { code: 'IS_DIR' });
      const now = Date.now();
      for (const [k, t] of tickets) if (t.exp < now) tickets.delete(k);
      const ticket = randomBytes(32).toString('base64url');
      tickets.set(ticket, { caller: callerOf(req), storage: req.body.storage, path: req.body.path, exp: now + TICKET_TTL_MS });
      return { url: `/api/modules/${ctx.moduleId}/download/${ticket}` };
    }));

  // Route publique (déclarée au manifeste) : le ticket aléatoire, à usage unique et de 60 s, tient lieu d'authentification.
  router.get('/download/:ticket', { logLevel: 'silent' }, async (req, reply) => {
    const t = tickets.get(req.params.ticket);
    tickets.delete(req.params.ticket);
    if (!t || t.exp < Date.now()) return reply.code(404).send({ error: 'NOT_FOUND', message: 'NOT_FOUND' });
    let h = null;
    try {
      h = await ctx.storage.open(t.caller, t.storage);
      const { stream, size } = await h.read(t.path);
      const handle = h;
      stream.once('close', () => { handle.close().catch(() => {}); });
      const name = t.path.split('/').filter(Boolean).pop();
      reply.header('content-type', 'application/octet-stream')
        .header('content-disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\%]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
        .header('cache-control', 'no-store');
      if (Number.isSafeInteger(size)) reply.header('content-length', size);
      return reply.send(stream);
    } catch (e) {
      await h?.close().catch(() => {});
      return send(reply, e);
    }
  });

  router.get('/transfers', act, async (req) => ({ transfers: await transfers.list(req.currentUser.role === 'admin' ? null : userId(req)) }));

  router.post('/transfers', {
    ...act,
    schema: body(['from', 'to'], {
      from: { type: 'object', required: ['storage', 'paths'], additionalProperties: false, properties: { storage: storageProp, paths: { type: 'array', minItems: 1, maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 4096 } } } },
      to: { type: 'object', required: ['storage', 'path'], additionalProperties: false, properties: { storage: storageProp, path: str() } },
      move: { type: 'boolean', default: false },
      conflict: { enum: ['error', 'skip', 'overwrite', 'rename'], default: 'error' },
    }),
  }, async (req, reply) => {
    const { from, to, move, conflict } = req.body;
    try {
      // Refus immédiat si l'un des deux stockages est fermé à cet utilisateur.
      const list = await ctx.storage.list(callerOf(req));
      const find = (ref) => list.find((s) => s.ref === ref);
      if (!find(from.storage) || !find(to.storage)) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
      if (find(to.storage).access !== 'write' || (move && find(from.storage).access !== 'write')) throw Object.assign(new Error('READ_ONLY'), { code: 'READ_ONLY' });
      const { view } = transfers.start({ caller: callerOf(req), userId: userId(req), by: userId(req), from: from.storage, to: to.storage, items: transfers.itemsFor(from.paths, to.path), move, conflict });
      return reply.code(202).send(view);
    } catch (e) { return send(reply, e); }
  });

  router.post('/transfers/:id/cancel', { ...act, schema: { params: { type: 'object', required: ['id'], properties: { id: str(64) } } } }, async (req, reply) => {
    try { transfers.cancel(req.params.id, req.currentUser.role === 'admin' ? null : userId(req)); return { ok: true }; } catch (e) { return send(reply, e); }
  });

  // Test d'un stockage avant enregistrement. Les secrets stockés ne sont réutilisés que si la cible est inchangée.
  router.post('/test-connection', { ...admin, schema: { body: { type: 'object', required: ['config'], properties: { instanceId: str(64), config: { type: 'object' } } } } }, async (req) => {
    const config = { ...req.body.config };
    let stored = null;
    if (req.body.instanceId) stored = (await ctx.getInstance(req.body.instanceId)).config;
    const same = stored && TARGETS.every((k) => String(config[k] ?? '') === String(stored[k] ?? ''));
    for (const k of SECRETS) {
      if (config[k] !== undefined && config[k] !== '' && config[k] !== MASK) continue;
      if (same && stored[k]) config[k] = stored[k]; else delete config[k];
    }
    return ctx.storage.test(String(config.transport ?? ''), config);
  });
}
