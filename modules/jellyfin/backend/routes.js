import { createClient, baseUrlOf, JellyfinError } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as A from './actions.js';
import { serverOf, updateOf } from './parse.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_target', 'invalid_request'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}
const known = (e) => e instanceof JellyfinError || e?.code === 'invalid_input';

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

  // ── Instantané & historique (mémoire/Mongo, aucun appel Jellyfin) ───────────────────────────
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

  // ── Jaquettes : JSON { dataUrl } (la clé API ne sort jamais ; apiFetch + CSP `data:`) ───────
  const itemParams = { type: 'object', required: ['id', 'itemId'], properties: { id: str(64), itemId: str(40) } };
  router.get('/instances/:id/items/:itemId/image', { schema: { params: itemParams, querystring: { type: 'object', properties: { w: { type: 'integer' }, h: { type: 'integer' } } } } },
    run(async (api, req, _inst, reply) => {
      const r = await A.art(api, req.params.itemId, req.query.w, req.query.h);
      reply.header('cache-control', 'private, max-age=300');
      return r;
    }));

  // ── Tâches planifiées ───────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/tasks', { schema: { params } }, run((api) => A.tasks(api).then((tasks) => ({ tasks }))));
  const taskParams = { type: 'object', required: ['id', 'taskId'], properties: { id: str(64), taskId: str(40) } };
  router.post('/instances/:id/tasks/:taskId/run', { schema: { params: taskParams }, ...act },
    doAction('task.run', async (api, req, inst) => { const r = await A.runTask(api, req.params.taskId); await recollect(inst); return r; }, (req) => `task:${String(req.params.taskId).slice(0, 40)}`));

  // ── Sessions ────────────────────────────────────────────────────────────────────────────────
  const sessParams = { type: 'object', required: ['id', 'sid'], properties: { id: str(64), sid: str(64) } };
  const sTarget = (req) => `session:${String(req.params.sid).slice(0, 64)}`;
  router.post('/instances/:id/sessions/:sid/message', {
    schema: { params: sessParams, body: { type: 'object', required: ['text'], additionalProperties: false, properties: { header: str(60), text: str(200), timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 } } } }, ...act,
  }, doAction('session.message', async (api, req) => A.sendMessage(api, req.params.sid, req.body), sTarget)); // texte jamais audité
  for (const [name, fn] of [['pause', A.pause], ['unpause', A.unpause]]) {
    router.post(`/instances/:id/sessions/:sid/${name}`, { schema: { params: sessParams }, ...act },
      doAction(`session.${name}`, async (api, req, inst) => { const r = await fn(api, req.params.sid); await recollect(inst); return { ...r, snapshot: stateOf(inst.id).snapshot }; }, sTarget));
  }
  router.post('/instances/:id/sessions/:sid/stop', {
    schema: { params: sessParams, body: { type: 'object', additionalProperties: false, properties: { message: str(200) } } }, ...act,
  }, doAction('session.stop', async (api, req, inst) => {
    await A.stop(api, req.params.sid, req.body?.message);
    ctx.events.emit('jellyfin.session.stopped', {}, { instanceId: inst.id, severity: 'info', persist: true }); // sans message libre
    await recollect(inst);
    return { ok: true, snapshot: stateOf(inst.id).snapshot };
  }, sTarget));

  // ── Bibliothèques ───────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/libraries/scan', { schema: { params }, ...act },
    doAction('library.scan', async (api, _req, inst) => { const r = await A.scanLibraries(api); await recollect(inst); return r; }, () => 'all'));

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
      const info = await api.json('System/Info'); // exige un accès administrateur
      const s = serverOf(info);
      return { ok: true, serverName: s.name, version: s.version, operatingSystem: s.os, updateAvailable: updateOf(info).available };
    } catch (e) { return { ok: false, error: known(e) ? e.code : 'error' }; }
  });
}
