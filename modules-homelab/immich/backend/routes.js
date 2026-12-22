import { createClient, baseUrlOf, ImmichError } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as A from './actions.js';
import { serverOf } from './parse.js';
import { SAFE_COMMANDS } from './validate.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const idParams = { type: 'object', required: ['id'], properties: { id: str(64) } };
const subParams = (name) => ({ type: 'object', required: ['id', name], properties: { id: str(64), [name]: str(40) } });
const ids = { type: 'array', minItems: 1, maxItems: 500, items: str(40) };

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_target', 'invalid_request'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}
const known = (e) => e instanceof ImmichError || e?.code === 'invalid_input';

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

  // ── Instantané & historique (mémoire/Mongo, aucun appel Immich) ─────────────────────────────
  router.get('/instances/:id/latest', { schema: { params: idParams } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.get('/instances/:id/history', { schema: { params: idParams, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.post('/instances/:id/refresh', { schema: { params: idParams }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Lectures directes ───────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/albums', { schema: { params: idParams } }, run((api) => A.albums(api).then((albums) => ({ albums }))));
  router.get('/instances/:id/users', { schema: { params: idParams } }, run((api) => A.users(api).then((users) => ({ users }))));
  router.get('/instances/:id/libraries', { schema: { params: idParams } }, run((api) => A.libraries(api).then((libraries) => ({ libraries }))));
  router.get('/instances/:id/jobs', { schema: { params: idParams } }, run((api) => A.jobs(api).then((jobs) => ({ jobs }))));

  // ── Jobs ────────────────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/jobs/:name', {
    schema: { params: subParams('name'), body: { type: 'object', required: ['command'], additionalProperties: false, properties: { command: { type: 'string', enum: [...SAFE_COMMANDS, 'empty', 'clear-failed'] } } } }, ...act,
  }, doAction('job.command', async (api, req, inst) => {
    const r = await A.runJob(api, req.params.name, req.body.command);
    await recollect(inst);
    return { ...r, snapshot: stateOf(inst.id).snapshot };
  }, (req) => `job:${String(req.params.name).slice(0, 40)}:${req.body.command}`));

  // ── Albums ──────────────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/albums', {
    schema: { params: idParams, body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: str(200), description: str(500), assetIds: ids } } }, ...act,
  }, doAction('album.create', (api, req) => A.createAlbum(api, req.body), () => 'album'));
  router.put('/instances/:id/albums/:albumId/assets', {
    schema: { params: subParams('albumId'), body: { type: 'object', required: ['assetIds'], additionalProperties: false, properties: { assetIds: ids } } }, ...act,
  }, doAction('album.add_assets', (api, req) => A.addAssets(api, req.params.albumId, req.body.assetIds), (req) => `album:${String(req.params.albumId).slice(0, 40)}`));
  router.put('/instances/:id/albums/:albumId/users', {
    schema: { params: subParams('albumId'), body: { type: 'object', required: ['userIds'], additionalProperties: false, properties: { userIds: { type: 'array', minItems: 1, maxItems: 50, items: str(40) }, role: { type: 'string', enum: ['editor', 'viewer'] } } } }, ...act,
  }, doAction('album.share', (api, req) => A.shareAlbum(api, req.params.albumId, req.body.userIds, req.body.role), (req) => `album:${String(req.params.albumId).slice(0, 40)}`));
  router.delete('/instances/:id/albums/:albumId', { schema: { params: subParams('albumId') }, ...act },
    doAction('album.delete', async (api, req, inst) => { const r = await A.deleteAlbum(api, req.params.albumId); await recollect(inst); return r; }, (req) => `album:${String(req.params.albumId).slice(0, 40)}`));

  // ── Assets ──────────────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/assets/delete', {
    schema: { params: idParams, body: { type: 'object', required: ['assetIds'], additionalProperties: false, properties: { assetIds: ids, force: { type: 'boolean' } } } }, ...act,
  }, doAction('asset.delete', async (api, req, inst) => { const r = await A.deleteAssets(api, req.body.assetIds, req.body.force); await recollect(inst); return r; },
    (req) => `assets:${req.body.assetIds.length}${req.body.force ? ':force' : ''}`));

  // ── Utilisateurs (mot de passe : jamais audité, jamais renvoyé) ─────────────────────────────
  router.post('/instances/:id/users', {
    schema: { params: idParams, body: { type: 'object', required: ['email', 'name', 'password'], additionalProperties: false, properties: { email: str(254), name: str(100), password: str(256) } } }, ...act,
  }, doAction('user.create', async (api, req, inst) => { const r = await A.createUser(api, req.body); await recollect(inst); return r; }, () => 'user'));
  router.patch('/instances/:id/users/:userId', {
    schema: { params: subParams('userId'), body: { type: 'object', additionalProperties: false, properties: { name: str(100), quotaGb: { type: ['integer', 'null'], minimum: 0, maximum: 1000000 } } } }, ...act,
  }, doAction('user.update', (api, req) => A.updateUser(api, req.params.userId, req.body), (req) => `user:${String(req.params.userId).slice(0, 40)}`));
  router.delete('/instances/:id/users/:userId', {
    schema: { params: subParams('userId'), querystring: { type: 'object', properties: { force: { type: 'boolean' } } } }, ...act,
  }, doAction('user.delete', async (api, req, inst) => { const r = await A.deleteUser(api, req.params.userId, req.query.force); await recollect(inst); return r; }, (req) => `user:${String(req.params.userId).slice(0, 40)}`));

  // ── Bibliothèques externes ──────────────────────────────────────────────────────────────────
  router.post('/instances/:id/libraries/:libraryId/scan', { schema: { params: subParams('libraryId') }, ...act },
    doAction('library.scan', (api, req) => A.scanLibrary(api, req.params.libraryId), (req) => `library:${String(req.params.libraryId).slice(0, 40)}`));
  router.delete('/instances/:id/libraries/:libraryId', { schema: { params: subParams('libraryId') }, ...act },
    doAction('library.delete', async (api, req, inst) => { const r = await A.deleteLibrary(api, req.params.libraryId); await recollect(inst); return r; }, (req) => `library:${String(req.params.libraryId).slice(0, 40)}`));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec une clé saisie.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['baseUrl'], additionalProperties: false, properties: { instanceId: str(64), baseUrl: str(2048), apiKey: str(256), ignoreSslErrors: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    const blank = (v) => !v || v === MASK;
    try {
      if (blank(cfg.apiKey) && cfg.instanceId) { // clé vide/masquée : on réutilise celle de l'instance stockée
        const stored = await getInstance(cfg.instanceId);
        // La clé stockée ne part jamais vers une autre cible que celle enregistrée.
        if (baseUrlOf(stored.config) !== baseUrlOf(cfg)) return { ok: false, error: 'token_required' };
        cfg.apiKey = stored.config.apiKey;
      }
      const api = createClient(cfg, ctx, { timeoutMs: 8000 });
      const about = await api.json('api/server/about');
      await api.json('api/users/me'); // valide la clé (about est public)
      return { ok: true, version: serverOf(about).version };
    } catch (e) { return { ok: false, error: known(e) ? e.code : 'error' }; }
  });
}
