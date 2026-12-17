// Routes montées sous /api/modules/file-editor. Rôles admin et operator ; le droit par stockage est appliqué par ctx.storage.
import { MAX_BYTES, readText, saveText } from './files.js';

const STATUS = { NOT_FOUND: 404, EXISTS: 409, CONFLICT: 409, NOT_DIR: 400, IS_DIR: 400, INVALID_INPUT: 400, INVALID_TARGET: 400, FORBIDDEN: 403, READ_ONLY: 403, DISABLED: 409, NOT_CONFIGURED: 409, TOO_LARGE: 413, UNSUPPORTED: 422, QUOTA: 429, ABORTED: 409 };
const str = (max = 4096) => ({ type: 'string', maxLength: max });
const storage = str(200);
const path = { type: 'string', minLength: 1, maxLength: 4096 };
const query = (required, properties) => ({ querystring: { type: 'object', required, properties } });
const callerOf = (req) => ({ role: req.currentUser.role });

export async function createRoutes(ctx) {
  const { router } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };

  const withStorage = async (req, reply, ref, opts, fn) => {
    let h = null;
    try { h = await ctx.storage.open(callerOf(req), ref, opts); return await fn(h); }
    catch (e) {
      if (typeof e?.code !== 'string') throw e;
      const code = /^[A-Z_]+$/.test(e.code) ? e.code : 'FAILED';
      return reply.code(STATUS[code] ?? 502).send({ error: code, message: code });
    } finally { await h?.close().catch(() => {}); }
  };

  router.get('/storages', act, async (req) => ({ storages: await ctx.storage.list(callerOf(req)) }));

  router.get('/fs/list', { ...act, schema: query(['storage'], { storage, path: str() }) },
    (req, reply) => withStorage(req, reply, req.query.storage, {}, async (h) => ({ entries: await h.listAll(req.query.path ?? '') })));

  router.get('/fs/file', { ...act, schema: query(['storage', 'path'], { storage, path }) },
    (req, reply) => withStorage(req, reply, req.query.storage, {}, async (h) => ({ ...(await readText(h, req.query.path)), access: h.access })));

  router.put('/fs/file', {
    ...act,
    bodyLimit: MAX_BYTES * 6 + 64 * 1024, // pire cas d'échappement JSON ; la taille réelle est vérifiée en octets UTF-8
    schema: {
      body: {
        type: 'object', required: ['storage', 'path', 'content'], additionalProperties: false,
        properties: { storage, path, content: { type: 'string' }, baseHash: str(64), create: { type: 'boolean' }, force: { type: 'boolean' } },
      },
    },
  }, (req, reply) => withStorage(req, reply, req.body.storage, { write: true }, async (h) => {
    const { content, baseHash, create, force } = req.body;
    const saved = await saveText(h, req.body.path, content, { baseHash, create, force });
    ctx.events.emit('file-editor.save', { storage: req.body.storage, path: req.body.path.slice(0, 500), by: String(req.currentUser._id ?? req.currentUser.id) }, { persist: true });
    return { ...saved, access: h.access };
  }));
}
