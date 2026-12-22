import { createClient, baseUrlOf, isPlainHttp, TnError } from './client.js';
import { collect } from './collect.js';
import { normSystem } from './collectors.js';
import { stateOf, loadLatest, loadHistory, loadPoolHistory, audit } from './state.js';
import * as A from './actions.js';
import * as V from './validate.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_target', 'invalid_request'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  // getInstance d'abord : 404 si l'instance n'appartient pas au module.
  const run = (fn) => async (req) => {
    const inst = await getInstance(req.params.id);
    try { return await fn(createClient(inst.config, ctx), req, inst); } catch (e) { if (e instanceof TnError || e.code) throw toHttp(e); throw e; }
  };
  const doAction = (name, fn, target = () => '') => run(async (api, req, inst) => {
    try {
      const r = await fn(api, req, inst);
      await audit(ctx, inst, name, target(req), 'ok', userOf(req));
      collect(inst, ctx, { force: true }).catch(() => {}); // recale l'état affiché (sans bloquer la réponse)
      return r;
    } catch (e) {
      await audit(ctx, inst, name, target(req), e.code ?? 'error', userOf(req));
      throw e;
    }
  });

  // ── Instantané & historique (mémoire/Mongo, aucun appel TrueNAS) ─────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.get('/instances/:id/pool-history', { schema: { params, querystring: { type: 'object', required: ['pool'], properties: { pool: str(128), days: { type: 'integer', minimum: 1, maximum: 90, default: 7 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, pool: req.query.pool, points: await loadPoolHistory(ctx, inst.id, req.query.pool, req.query.days) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Lectures en direct ──────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/datasets', { schema: { params } }, run(async (api, _req, inst) => ({ datasets: await A.listDatasets(api, stateOf(inst.id)) })));
  router.get('/instances/:id/snapshots', { schema: { params, querystring: { type: 'object', properties: { dataset: str(255), limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 } } } } },
    run(async (api, req) => {
      const { dataset, limit } = req.query;
      const ds = dataset ? V.dataset(dataset) : undefined;
      return A.listSnapshots(api, { dataset: ds, limit });
    }));

  // ── Snapshots (les identifiants ZFS passent dans le corps, jamais dans le chemin Fastify) ───
  router.post('/instances/:id/snapshots', { schema: { params, body: { type: 'object', required: ['dataset', 'name'], additionalProperties: false, properties: { dataset: str(255), name: str(200), recursive: { type: 'boolean' } } } }, ...act },
    doAction('snapshot.create', (api, req, inst) => A.createSnapshot(api, stateOf(inst.id), req.body), (req) => `${req.body.dataset}@${req.body.name}`));
  router.post('/instances/:id/snapshots/delete', { schema: { params, body: { type: 'object', required: ['snapshotId', 'confirm'], additionalProperties: false, properties: { snapshotId: str(460), confirm: str(460) } } }, ...act },
    doAction('snapshot.delete', (api, req) => A.deleteSnapshot(api, req.body), (req) => String(req.body.snapshotId).slice(0, 460)));

  // ── Pools ───────────────────────────────────────────────────────────────────────────────────
  router.post('/instances/:id/pools/:poolId/scrub', { schema: { params: { type: 'object', required: ['id', 'poolId'], properties: { id: str(64), poolId: str(12) } }, body: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { enum: ['start', 'stop'] } } } }, ...act },
    doAction('pool.scrub', (api, req) => A.scrub(api, req.params.poolId, req.body.action), (req) => `${req.params.poolId}:${req.body.action}`));

  // ── Services ────────────────────────────────────────────────────────────────────────────────
  const svcParams = { type: 'object', required: ['id', 'service'], properties: { id: str(64), service: str(40) } };
  router.post('/instances/:id/services/:service/action', { schema: { params: svcParams, body: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { enum: ['start', 'stop', 'restart'] } } } }, ...act },
    doAction('service.action', async (api, req, inst) => {
      const r = await A.serviceAction(api, req.params.service, req.body.action);
      ctx.events.emit('truenas.service-changed', { service: r.service, action: r.action }, { instanceId: inst.id, severity: 'info' });
      return r;
    }, (req) => `${req.params.service}:${req.body.action}`));
  router.post('/instances/:id/services/:service/enable', { schema: { params: svcParams, body: { type: 'object', required: ['enable'], additionalProperties: false, properties: { enable: { type: 'boolean' } } } }, ...act },
    doAction('service.enable', (api, req) => A.setServiceEnabled(api, req.params.service, req.body.enable), (req) => `${req.params.service}:${req.body.enable}`));

  // ── Alertes ─────────────────────────────────────────────────────────────────────────────────
  const alertBody = { type: 'object', required: ['alertId'], additionalProperties: false, properties: { alertId: str(64) } };
  router.post('/instances/:id/alerts/dismiss', { schema: { params, body: alertBody }, ...act }, doAction('alert.dismiss', (api, req) => A.alertSet(api, req.body.alertId, true), (req) => req.body.alertId));
  router.post('/instances/:id/alerts/restore', { schema: { params, body: alertBody }, ...act }, doAction('alert.restore', (api, req) => A.alertSet(api, req.body.alertId, false), (req) => req.body.alertId));

  // ── Réplication / Cloud Sync ────────────────────────────────────────────────────────────────
  const taskParams = { type: 'object', required: ['id', 'taskId'], properties: { id: str(64), taskId: str(12) } };
  router.post('/instances/:id/replication/:taskId/run', { schema: { params: taskParams }, ...act }, doAction('replication.run', (api, req) => A.runTask(api, 'replication', req.params.taskId), (req) => req.params.taskId));
  router.post('/instances/:id/cloudsync/:taskId/run', { schema: { params: taskParams }, ...act }, doAction('cloudsync.run', (api, req) => A.runTask(api, 'cloudsync', req.params.taskId), (req) => req.params.taskId));

  // ── Test de connexion (admin) ───────────────────────────────────────────────────────────────
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['baseUrl'], additionalProperties: false, properties: { instanceId: str(64), baseUrl: str(2048), apiKey: str(1024), ignoreSslErrors: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    try {
      if ((!cfg.apiKey || cfg.apiKey === MASK) && cfg.instanceId) { // clé vide/masquée : on réutilise celle de l'instance stockée
        const stored = await getInstance(cfg.instanceId);
        // La clé stockée ne part jamais vers une autre cible que celle enregistrée.
        if (baseUrlOf(stored.config) !== baseUrlOf(cfg)) return { ok: false, error: 'apikey_required' };
        cfg.apiKey = stored.config.apiKey;
      }
      const info = await createClient(cfg, ctx, { timeoutMs: 8000 }).getObject('system/info');
      const s = normSystem(info);
      return { ok: true, flavor: s.flavor, version: s.version, hostname: s.hostname, cpuModel: s.cpuModel, ramTotal: s.ramTotal, uptimeSec: s.uptimeSec, insecureTransport: isPlainHttp(cfg) };
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
