import { createClient, baseUrlOf, PlexError } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as A from './actions.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_target', 'invalid_request'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}
const known = (e) => e instanceof PlexError || e?.code === 'invalid_input';

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  // getInstance d'abord : 404 si l'instance n'appartient pas au module.
  const run = (fn) => async (req, reply) => {
    const inst = await getInstance(req.params.id);
    try { return await fn(createClient(inst.config, ctx), req, inst, reply); } catch (e) { if (known(e)) throw toHttp(e); throw e; }
  };
  const doAction = (name, fn, target = () => '') => run(async (api, req, inst, reply) => {
    try {
      const r = await fn(api, req, inst, reply);
      await audit(ctx, inst, name, target(req), 'ok', userOf(req));
      return r;
    } catch (e) {
      await audit(ctx, inst, name, target(req), e.code ?? 'error', userOf(req));
      throw e;
    }
  });
  const recollect = (inst) => collect(inst, ctx, { force: true }).catch(() => {});

  // ── Instantané & historique (mémoire/Mongo, aucun appel Plex) ───────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Jaquettes : JSON { dataUrl } (le jeton Plex ne sort jamais ; apiFetch + CSP `data:`) ─────
  router.get('/instances/:id/art', { schema: { params, querystring: { type: 'object', required: ['path'], properties: { path: str(300), w: { type: 'integer' }, h: { type: 'integer' } } } } },
    run(async (api, req, _inst, reply) => {
      const r = await A.art(api, req.query.path, req.query.w, req.query.h);
      reply.header('cache-control', 'private, max-age=300');
      return r;
    }));

  // ── Maintenance (lecture) ───────────────────────────────────────────────────────────────────
  router.get('/instances/:id/butler', { schema: { params } }, run((api) => A.butler(api).then((tasks) => ({ tasks }))));

  // ── Sessions ────────────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/sessions/:sid/terminate', {
    schema: { params: { type: 'object', required: ['id', 'sid'], properties: { id: str(64), sid: str(128) } }, body: { type: 'object', additionalProperties: false, properties: { reason: str(200) } } }, ...act,
  }, doAction('session.terminate', async (api, req, inst) => {
    await A.terminateSession(api, req.params.sid, req.body?.reason);
    ctx.events.emit('plex.session.terminated', {}, { instanceId: inst.id, severity: 'info', persist: true }); // sans raison libre
    await recollect(inst);
    return { ok: true, snapshot: stateOf(inst.id).snapshot };
  }, (req) => `session:${String(req.params.sid).slice(0, 64)}`));

  // ── Bibliothèques ───────────────────────────────────────────────────────────────────────────
  const sec = { type: 'object', required: ['id', 'sectionId'], properties: { id: str(64), sectionId: str(10) } };
  router.post('/instances/:id/libraries/:sectionId/scan', { schema: { params: sec }, ...act },
    doAction('library.scan', async (api, req, inst) => { const r = await A.scanLibrary(api, req.params.sectionId); await recollect(inst); return r; }, (req) => `section:${req.params.sectionId}`));
  router.post('/instances/:id/libraries/:sectionId/empty-trash', { schema: { params: sec }, ...act },
    doAction('library.empty-trash', (api, req) => A.emptyTrash(api, req.params.sectionId), (req) => `section:${req.params.sectionId}`));
  router.post('/instances/:id/optimize', { schema: { params }, ...act }, doAction('database.optimize', (api) => A.optimize(api)));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec un jeton saisi.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['baseUrl'], additionalProperties: false, properties: { instanceId: str(64), baseUrl: str(2048), plexToken: str(256), ignoreSslErrors: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    const blank = (v) => !v || v === MASK;
    try {
      if (blank(cfg.plexToken) && cfg.instanceId) { // jeton vide/masqué : on réutilise celui de l'instance stockée
        const stored = await getInstance(cfg.instanceId);
        // Le jeton stocké ne part jamais vers une autre cible que celle enregistrée.
        if (baseUrlOf(stored.config) !== baseUrlOf(cfg)) return { ok: false, error: 'token_required' };
        cfg.plexToken = stored.config.plexToken;
      }
      const api = createClient(cfg, ctx, { timeoutMs: 8000 });
      const [root, ident] = await Promise.all([api.container(''), api.container('identity')]);
      return {
        ok: true, friendlyName: String(root.friendlyName ?? '').slice(0, 80) || null, version: String(root.version ?? ident.version ?? '').slice(0, 60) || null,
        platform: String(root.platform ?? '').slice(0, 60) || null, plexPass: root.myPlexSubscription === undefined ? null : root.myPlexSubscription === true || root.myPlexSubscription === 1,
      };
    } catch (e) { return { ok: false, error: known(e) ? e.code : 'error' }; }
  });
}
