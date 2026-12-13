import { createClient, BkError } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadJobs, audit, forgetPushAsset } from './state.js';
import * as A from './actions.js';
import * as V from './validate.js';
import { ingestSchema, tokenOk, toRecord, applyRecord, rateOk } from './ingest.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const idParams = { type: 'object', required: ['id'], properties: { id: str(64) } };
const instParams = { type: 'object', required: ['instanceId'], properties: { instanceId: str(64) } };
const ctrl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_target', 'invalid_token', 'invalid_request', 'invalid_provider', 'unsupported_provider'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);

  /** Résout l'instance (404 si elle n'appartient pas au module) puis exécute fn avec un client prêt. */
  const withApi = (fn) => async (req) => {
    const inst = await getInstance(req.params.instanceId ?? req.params.id);
    try { return await fn(createClient(inst.config, ctx), req, inst); } catch (e) { if (e instanceof BkError) throw toHttp(e); throw e; }
  };
  const action = (name, targetOf, fn) => withApi(async (api, req, inst) => {
    const target = targetOf(req);
    try {
      const r = await fn(api, req, inst);
      await audit(ctx, inst, name, target, 'ok', userOf(req));
      return { ok: true, ...r };
    } catch (e) { await audit(ctx, inst, name, target, e.code ?? 'error', userOf(req)); throw e; }
  });
  const verifyBody = { type: 'object', required: ['store'], additionalProperties: false, properties: { store: str(64), backupType: str(8), backupId: str(64), backupTime: { type: 'integer' } } };

  // ── Lectures (mémoire / Mongo, aucun appel distant) ─────────────────────────────────────────────
  router.get('/instances/:id/latest', { schema: { params: idParams } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.get('/instances/:id/jobs', { schema: { params: idParams, querystring: { type: 'object', properties: { status: { type: 'string', enum: ['ok', 'warning', 'failed', 'running'] }, kind: str(16), days: { type: 'integer', minimum: 1, maximum: 90 }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    const { status, kind, days, limit } = req.query;
    const rows = await loadJobs(ctx, inst.id, { status, kind, limit, sinceMs: days ? Date.now() - days * 86_400_000 : 0 });
    if (rows) return { instanceId: inst.id, jobs: rows };
    const jobs = ((await loadLatest(ctx, inst.id))?.jobs ?? []).filter((j) => (!status || j.status === status) && (!kind || j.kind === kind)).slice(0, limit);
    return { instanceId: inst.id, jobs };
  });
  router.post('/instances/:id/refresh', { schema: { params: idParams }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // Journal d'une tâche PBS/PVE (200 dernières lignes, caractères de contrôle retirés), à la demande.
  router.get('/instances/:id/jobs/log', { schema: { params: idParams, querystring: { type: 'object', required: ['upid'], properties: { upid: str(320), node: str(64) } } } }, withApi(async (api, req, inst) => {
    const upid = V.checkUpid(req.query.upid);
    const cfg = inst.config;
    let path;
    if (cfg.providerType === 'pbs') path = `nodes/localhost/tasks/${encodeURIComponent(upid)}/log`;
    else if (cfg.providerType === 'pve-backup') { if (!/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(req.query.node ?? '')) throw new BkError('invalid_input'); path = `nodes/${encodeURIComponent(req.query.node)}/tasks/${encodeURIComponent(upid)}/log`; } else throw new BkError('unsupported_provider');
    const rows = await api.get(path, { start: 0, limit: 200 });
    return { lines: (Array.isArray(rows) ? rows : []).slice(0, 200).map((r) => String(r?.t ?? '').replace(ctrl, '').slice(0, 500)) };
  }));

  // ── Actions (admin/operator ; audit + événement persisté) ───────────────────────────────────────
  router.post('/:instanceId/verify', { schema: { params: instParams, body: verifyBody }, ...act },
    action('verify', (r) => `${r.body.store}${r.body.backupType ? `:${r.body.backupType}/${r.body.backupId}` : ''}`, (api, req, inst) => A.pbsVerify(api, inst.config, req.body)));
  router.post('/:instanceId/gc', { schema: { params: instParams, body: { type: 'object', required: ['store'], additionalProperties: false, properties: { store: str(64) } } }, ...act },
    action('gc', (r) => r.body.store, (api, req, inst) => A.pbsGc(api, inst.config, req.body.store)));
  router.post('/:instanceId/trigger', { schema: { params: instParams, body: { type: 'object', additionalProperties: false, properties: { jobId: str(64), kind: str(16), taskId: { type: 'integer' } } } }, ...act },
    action('trigger', (r) => r.body.jobId ?? `${r.body.kind}:${r.body.taskId}`, (api, req, inst) => A.trigger(api, inst.config, req.body)));
  // « Oublier » un actif push disparu (retiré volontairement) : admin uniquement.
  router.delete('/instances/:id/assets/:assetId', { schema: { params: { type: 'object', required: ['id', 'assetId'], properties: { id: str(64), assetId: str(128) } } }, preHandler: router.requireRole('admin') }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (inst.config?.providerType !== 'webhook-push' || !V.ASSET_ID.test(req.params.assetId)) throw Object.assign(new Error('invalid_input'), { statusCode: 400 });
    const n = await forgetPushAsset(ctx, inst.id, req.params.assetId);
    await audit(ctx, inst, 'forget', req.params.assetId, n ? 'ok' : 'NOT_FOUND', userOf(req));
    if (inst.enabled) await collect(inst, ctx, { force: true });
    return { ok: n > 0 };
  });

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['providerType'], additionalProperties: false, properties: { instanceId: str(64), providerType: str(16), baseUrl: str(300), apiTokenId: str(130), apiTokenSecret: str(256), ignoreSslErrors: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    delete cfg.instanceId;
    if (cfg.providerType === 'webhook-push') {
      let ingestPath = null;
      if (req.body.instanceId) { await getInstance(req.body.instanceId); ingestPath = `/api/modules/${ctx.moduleId}/ingest/${req.body.instanceId}`; }
      return { ok: true, mode: 'webhook-push', ingestPath }; // le jeton existant n'est jamais renvoyé
    }
    const blank = (v) => !v || v === MASK;
    if (req.body.instanceId && (blank(cfg.apiTokenId) || blank(cfg.apiTokenSecret))) { // champs vides/masqués : secret de l'instance stockée
      const stored = await getInstance(req.body.instanceId);
      // Le secret stocké ne part jamais vers une autre cible que celle enregistrée.
      if (stored.config.providerType !== cfg.providerType || String(stored.config.baseUrl ?? '').replace(/\/+$/, '') !== String(cfg.baseUrl ?? '').replace(/\/+$/, '')) return { ok: false, error: 'secret_required' };
      if (blank(cfg.apiTokenId)) cfg.apiTokenId = stored.config.apiTokenId;
      if (blank(cfg.apiTokenSecret)) cfg.apiTokenSecret = stored.config.apiTokenSecret;
    }
    const invalid = V.checkConfig(cfg);
    if (invalid) return { ok: false, error: invalid };
    try {
      const api = createClient(cfg, ctx, { timeoutMs: 8000 });
      if (cfg.providerType === 'pbs') {
        const version = await api.get('version');
        const usage = await api.get('status/datastore-usage');
        return { ok: true, version: version?.version ? String(version.version) : null, datastores: Array.isArray(usage) ? usage.length : 0 };
      }
      if (cfg.providerType === 'pve-backup') {
        const version = await api.get('version');
        const jobs = await api.get('cluster/backup');
        return { ok: true, version: version?.version ? String(version.version) : null, jobs: Array.isArray(jobs) ? jobs.length : 0 };
      }
      const info = await api.get('system/info');
      const [r, c] = await Promise.all([api.get('replication'), api.get('cloudsync')]);
      return { ok: true, version: info?.version ? String(info.version) : null, replication: Array.isArray(r) ? r.length : 0, cloudsync: Array.isArray(c) ? c.length : 0 };
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });

  // ── Ingestion universelle (publique : authentifiée par Bearer = apiTokenSecret) ─────────────────
  router.post('/ingest/:instanceId', {
    logLevel: 'silent', bodyLimit: 65_536, config: { rateLimit: { max: 300, timeWindow: '1 minute' } },
    schema: { params: instParams, body: ingestSchema },
  }, async (req, reply) => {
    const notFound = () => reply.code(404).send({ error: 'not_found' }); // réponse uniforme : n'indique pas pourquoi
    let inst;
    try { inst = await getInstance(req.params.instanceId); } catch { return notFound(); }
    if (!inst.enabled || inst.config?.providerType !== 'webhook-push' || !tokenOk(inst.config, req.headers.authorization)) return notFound();
    if (!rateOk(stateOf(inst.id))) return reply.code(429).send({ error: 'rate_limited' });
    let rec;
    try { rec = toRecord(req.body); } catch { return reply.code(400).send({ error: 'invalid_input' }); }
    try { const r = await applyRecord(ctx, inst, rec); return reply.code(202).send({ ok: true, state: r.classified }); } catch (e) {
      ctx.logger?.warn?.({ err: e?.code ?? 'error' }, 'backup-monitor: ingestion échouée');
      return reply.code(500).send({ error: 'error' });
    }
  });
}

