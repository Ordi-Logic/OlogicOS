import { createClient, baseUrlOf, QbitError } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as A from './actions.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const hashesSchema = { anyOf: [{ type: 'string', enum: ['all'] }, { type: 'array', maxItems: 500, items: str(64) }] };
const BODY_LIMIT = 3 * 1024 * 1024; // .torrent en base64 (≤ 5 × 1 Mio)

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
// Jamais 401 : le navigateur le lirait comme une session OlogicOS expirée.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_target', 'invalid_request'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}
const known = (e) => e instanceof QbitError || e?.code === 'invalid_input';
const hashTarget = (h) => (h === 'all' ? 'all' : Array.isArray(h) ? `${h.length}:${String(h[0] ?? '').slice(0, 8)}` : '');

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
  const withSnapshot = (fn) => async (api, req, inst, reply) => {
    const r = await fn(api, req, inst, reply);
    await collect(inst, ctx, { force: true }).catch(() => {});
    return { ...r, snapshot: stateOf(inst.id).snapshot };
  };

  // ── Instantané & historique (mémoire/Mongo, aucun appel qBittorrent) ────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 360, default: 120 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Inspection d'un torrent (lecture) ───────────────────────────────────────────────────────
  router.get('/instances/:id/torrents/:hash/:kind', {
    schema: { params: { type: 'object', required: ['id', 'hash', 'kind'], properties: { id: str(64), hash: str(64), kind: { type: 'string', enum: ['properties', 'trackers', 'peers', 'files'] } } } },
  }, run((api, req) => A.inspect(api, req.params.kind, req.params.hash).then((data) => ({ kind: req.params.kind, data }))));

  // ── Ajout ───────────────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/torrents/add', {
    bodyLimit: BODY_LIMIT, ...act,
    schema: {
      params,
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          urls: { anyOf: [str(200_000), { type: 'array', maxItems: 50, items: str(4096) }] },
          files: { type: 'array', maxItems: 5, items: { type: 'object', required: ['name', 'dataBase64'], additionalProperties: false, properties: { name: str(200), dataBase64: str(1_500_000) } } },
          category: str(100), tags: { anyOf: [str(1000), { type: 'array', maxItems: 20, items: str(50) }] }, savePath: str(400), paused: { type: 'boolean' },
        },
      },
    },
  }, doAction('torrent.add', withSnapshot((api, req) => A.addTorrents(api, req.body ?? {})), (req) => `n:${(req.body?.files?.length ?? 0) + (typeof req.body?.urls === 'string' ? req.body.urls.split('\n').length : req.body?.urls?.length ?? 0)}`));

  // ── Contrôle unitaire / groupé ──────────────────────────────────────────────────────────────
  for (const action of ['resume', 'pause', 'recheck', 'reannounce']) {
    router.post(`/instances/:id/torrents/${action}`, { schema: { params, body: { type: 'object', required: ['hashes'], additionalProperties: false, properties: { hashes: hashesSchema } } }, ...act },
      doAction(`torrent.${action}`, withSnapshot((api, req) => A.control(api, action, req.body.hashes)), (req) => hashTarget(req.body?.hashes)));
  }
  router.post('/instances/:id/torrents/category', { schema: { params, body: { type: 'object', required: ['hashes', 'category'], additionalProperties: false, properties: { hashes: hashesSchema, category: str(100) } } }, ...act },
    doAction('torrent.category', withSnapshot((api, req) => A.setCategory(api, req.body.hashes, req.body.category)), (req) => hashTarget(req.body?.hashes)));
  for (const mode of ['add', 'remove']) {
    router.post(`/instances/:id/torrents/tags/${mode}`, { schema: { params, body: { type: 'object', required: ['hashes', 'tags'], additionalProperties: false, properties: { hashes: hashesSchema, tags: { type: 'array', maxItems: 20, items: str(50) } } } }, ...act },
      doAction(`torrent.tags.${mode}`, withSnapshot((api, req) => A.setTags(api, mode, req.body.hashes, req.body.tags)), (req) => hashTarget(req.body?.hashes)));
  }
  // Suppression : `deleteFiles` obligatoire et explicite ; `true` exige en plus `confirm: true`.
  router.post('/instances/:id/torrents/delete', {
    schema: { params, body: { type: 'object', required: ['hashes', 'deleteFiles'], additionalProperties: false, properties: { hashes: { type: 'array', minItems: 1, maxItems: 500, items: str(64) }, deleteFiles: { type: 'boolean' }, confirm: { type: 'boolean' } } } }, ...act,
  }, doAction('torrent.delete', withSnapshot((api, req) => A.control(api, 'delete', req.body.hashes, { deleteFiles: req.body.deleteFiles, confirm: req.body.confirm })),
    (req) => `${hashTarget(req.body?.hashes)}${req.body?.deleteFiles ? ':files' : ''}`));

  // ── Contrôle global ─────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/transfer/toggle-alt-speed', { schema: { params, body: { type: 'object', additionalProperties: false, properties: { enabled: { type: 'boolean' } } } }, ...act },
    doAction('transfer.alt-speed', withSnapshot((api, req) => A.setAltSpeed(api, req.body?.enabled))));
  router.post('/instances/:id/transfer/pause-all', { schema: { params }, ...act }, doAction('transfer.pause-all', withSnapshot((api) => A.control(api, 'pause', 'all'))));
  router.post('/instances/:id/transfer/resume-all', { schema: { params }, ...act }, doAction('transfer.resume-all', withSnapshot((api) => A.control(api, 'resume', 'all'))));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['baseUrl'], additionalProperties: false, properties: { instanceId: str(64), baseUrl: str(2048), username: str(256), password: str(256), ignoreSslErrors: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    const blank = (v) => !v || v === MASK;
    try {
      if (blank(cfg.password) && cfg.instanceId) { // mot de passe vide/masqué : on réutilise celui de l'instance stockée
        const stored = await getInstance(cfg.instanceId);
        // Le secret stocké ne part jamais vers une autre cible ni avec un autre compte que ceux enregistrés.
        if (baseUrlOf(stored.config) !== baseUrlOf(cfg) || (cfg.username ?? stored.config.username) !== stored.config.username) return { ok: false, error: 'password_required' };
        cfg.username = stored.config.username;
        cfg.password = stored.config.password;
      }
      const api = createClient(cfg, ctx, { timeoutMs: 8000 });
      await api.login();
      const [version, webApiVersion] = await Promise.all([api.version(), api.webApiVersion()]);
      await api.logout();
      return { ok: true, version, webApiVersion };
    } catch (e) { return { ok: false, error: known(e) ? e.code : 'error' }; }
  });
}
