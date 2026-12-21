import { createClient, WpError, normalizeBaseUrl, POST_STATUS, COMMENT_STATUS } from './client.js';
import * as D from './data.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, audit } from './state.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const idParams = (k) => ({ type: 'object', required: ['id', k], properties: { id: str(64), [k]: { type: 'string', pattern: '^[1-9][0-9]{0,9}$' } } });
const listQuery = { type: 'object', additionalProperties: false, properties: { status: { enum: POST_STATUS }, search: str(200), page: { type: 'integer', minimum: 1, maximum: 1000 }, per_page: { type: 'integer', minimum: 1, maximum: 100 } } };
const intArray = { type: 'array', maxItems: 50, items: { type: 'integer', minimum: 1 } };
const postFields = {
  title: str(500), content: str(500_000), excerpt: str(5000), status: { enum: ['draft', 'pending', 'publish', 'private', 'future'] }, categories: intArray, tags: intArray,
};

// Traduit une erreur en réponse HTTP : code seulement. L'échec d'authentification WordPress devient 502 (pas 401 : le front y verrait une session expirée).
function toHttp(e) {
  const bad = /^(invalid_|invalid$)/.test(e.code ?? '');
  const statusCode = bad ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : e.code === 'RATE_LIMIT' ? 429 : e.code === 'TIMEOUT' ? 504 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  // getInstance d'abord : 404 si l'instance n'appartient pas au module.
  const run = (fn) => async (req) => {
    const inst = await getInstance(req.params.id);
    try { return await fn(createClient(inst.config, ctx), req, inst); } catch (e) { if (e instanceof WpError) throw toHttp(e); throw e; }
  };
  const q = (r) => ({ status: r.query.status, search: r.query.search, page: r.query.page, perPage: r.query.per_page });

  // ── Instantané (aucun appel WordPress) ──────────────────────────────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Test, vue d'ensemble ────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/test', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    try { return await D.testConnection(createClient(inst.config, ctx)); } catch (e) { if (e instanceof WpError) return { ok: false, error: e.code }; throw e; }
  });
  router.get('/instances/:id/overview', { schema: { params } }, run((api) => D.overview(api)));

  // ── Contenu ─────────────────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/posts', { schema: { params, querystring: listQuery } }, run((api, req) => D.listPosts(api, q(req))));
  router.post('/instances/:id/posts', { schema: { params, body: { type: 'object', additionalProperties: false, properties: postFields } }, ...act },
    run(async (api, req, inst) => { const p = await D.createPost(api, req.body); await audit(ctx, inst, 'post.create', { postId: p.id, status: p.status }, userOf(req)); return p; }));
  router.put('/instances/:id/posts/:postId', { schema: { params: idParams('postId'), body: { type: 'object', additionalProperties: false, properties: postFields } }, ...act },
    run(async (api, req, inst) => { const p = await D.updatePost(api, req.params.postId, req.body); await audit(ctx, inst, 'post.update', { postId: p.id, status: p.status }, userOf(req)); return p; }));
  router.delete('/instances/:id/posts/:postId', { schema: { params: idParams('postId'), querystring: { type: 'object', additionalProperties: false, properties: { force: { type: 'boolean' } } } }, ...act },
    run(async (api, req, inst) => { const r = await D.deletePost(api, req.params.postId, req.query.force === true); await audit(ctx, inst, r.deleted ? 'post.delete' : 'post.trash', { postId: r.id }, userOf(req)); return r; }));
  router.get('/instances/:id/pages', { schema: { params, querystring: listQuery } }, run((api, req) => D.listPages(api, q(req))));
  router.get('/instances/:id/media', { schema: { params, querystring: { type: 'object', additionalProperties: false, properties: { page: { type: 'integer', minimum: 1, maximum: 1000 }, per_page: { type: 'integer', minimum: 1, maximum: 100 } } } } },
    run((api, req) => D.listMedia(api, { page: req.query.page, perPage: req.query.per_page })));

  // ── Commentaires ────────────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/comments', { schema: { params, querystring: { type: 'object', additionalProperties: false, properties: { status: { enum: COMMENT_STATUS }, page: { type: 'integer', minimum: 1, maximum: 1000 }, per_page: { type: 'integer', minimum: 1, maximum: 100 } } } } },
    run((api, req) => D.listComments(api, { status: req.query.status, page: req.query.page, perPage: req.query.per_page })));
  router.put('/instances/:id/comments/:commentId', { schema: { params: idParams('commentId'), body: { type: 'object', required: ['status'], additionalProperties: false, properties: { status: { enum: COMMENT_STATUS } } } }, ...act },
    run(async (api, req, inst) => { const c = await D.moderateComment(api, req.params.commentId, req.body.status); await audit(ctx, inst, 'comment.moderate', { commentId: c.id, status: c.status }, userOf(req)); return c; }));

  // ── Extensions ──────────────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/plugins', { schema: { params } }, run((api) => D.listPlugins(api)));
  // L'identifiant d'extension contient un « / » (ex. akismet/akismet) : paramètre joker.
  router.put('/instances/:id/plugins/*', { schema: { params: { type: 'object', required: ['id'], properties: { id: str(64), '*': str(200) } }, body: { type: 'object', required: ['status'], additionalProperties: false, properties: { status: { enum: ['active', 'inactive'] } } } }, ...act },
    run(async (api, req, inst) => { const p = await D.setPlugin(api, req.params['*'], req.body.status); await audit(ctx, inst, 'plugin.set', { plugin: p.plugin, status: p.status }, userOf(req)); return p; }));

  // ── Test depuis le formulaire d'instance (avant enregistrement) ─────────────────────────────
  router.post('/test-connection', {
    preHandler: router.requireRole('admin', 'operator'),
    schema: { body: { type: 'object', additionalProperties: false, properties: { instanceId: str(64), baseUrl: str(500), username: str(120), appPassword: str(256), timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 } } } },
  }, async (req) => {
    const cfg = { baseUrl: req.body.baseUrl, username: req.body.username, appPassword: req.body.appPassword, timeoutMs: req.body.timeoutMs };
    try {
      if (req.body.instanceId) {
        const stored = (await getInstance(req.body.instanceId)).config;
        // Le mot de passe stocké n'est jamais réutilisé si l'URL ou l'utilisateur change.
        const same = (!cfg.baseUrl || normalizeBaseUrl(cfg.baseUrl) === normalizeBaseUrl(stored.baseUrl)) && (!cfg.username || cfg.username === stored.username);
        if (!cfg.appPassword || cfg.appPassword === MASK) { if (!same) return { ok: false, error: 'AUTH' }; cfg.appPassword = stored.appPassword; }
        cfg.baseUrl ||= stored.baseUrl; cfg.username ||= stored.username; cfg.timeoutMs ||= stored.timeoutMs;
      }
      return await D.testConnection(createClient(cfg, ctx));
    } catch (e) { return { ok: false, error: e instanceof WpError ? e.code : 'error' }; }
  });
}
