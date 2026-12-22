import { createClient, baseUrlOf, HaError } from './client.js';
import { ensureSession, loadPins, upsertPin, removePin, reorderPins, audit, runService } from './state.js';
import * as A from './actions.js';
import * as O from './ops.js';
import { isEntityId } from './filter.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const known = (e) => e instanceof HaError || ['invalid_input', 'NOT_FOUND', 'NOT_CONNECTED', 'SERVICE_FAILED', 'FORBIDDEN', 'too_many_pins', 'not_synced', 'INVALID_ENTITY', 'UNSUPPORTED', 'BUSY', 'CONFIG_INVALID'].includes(e?.code);

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_target', 'invalid_request', 'INVALID_ENTITY', 'too_many_pins', 'UNSUPPORTED', 'CONFIG_INVALID'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'BUSY' ? 409 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403
    : ['NOT_CONNECTED', 'not_synced'].includes(e.code) ? 503 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);

  // getInstance d'abord : 404 si l'instance n'appartient pas au module.
  const withInstance = (fn) => async (req, reply) => {
    const inst = await getInstance(req.params.id);
    try { return await fn(inst, req, reply); } catch (e) { if (known(e)) throw toHttp(e); throw e; }
  };
  const pinView = (pins, cache) => pins.map((p) => ({ ...p, entity: cache?.get(p.entityId) ?? null }));

  // ── Test de connexion (REST /api/ + /api/config), jeton jamais renvoyé ──────────────────────
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['baseUrl'], additionalProperties: false, properties: { instanceId: str(64), baseUrl: str(2048), accessToken: str(512), ignoreSslErrors: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    const blank = (v) => !v || v === MASK;
    try {
      if (blank(cfg.accessToken) && cfg.instanceId) { // jeton vide/masqué : on réutilise celui de l'instance stockée
        const stored = await getInstance(cfg.instanceId);
        // Le jeton stocké ne part jamais vers une autre cible que celle enregistrée.
        if (baseUrlOf(stored.config) !== baseUrlOf(cfg)) return { ok: false, error: 'token_required' };
        cfg.accessToken = stored.config.accessToken;
      }
      return { ok: true, ...(await createClient(cfg, ctx, { timeoutMs: 8000 }).test()) };
    } catch (e) { return { ok: false, error: known(e) ? e.code : 'error' }; }
  });

  // ── Lecture : tout vient du cache mémoire alimenté par le WebSocket (aucun appel HA) ──────────
  router.get('/instances/:id/state', { schema: { params } }, withInstance(async (inst) => {
    const s = await ensureSession(ctx, inst);
    const pins = await loadPins(ctx, inst.id);
    return {
      instanceId: inst.id,
      connection: s ? s.status() : { state: 'disabled', since: Date.now(), haVersion: null, entities: 0, truncated: 0, error: null },
      pinned: pinView(pins, s?.cache),
      areas: s?.cache.areas() ?? [],
    };
  }));

  router.get('/instances/:id/entities', {
    schema: { params, querystring: { type: 'object', properties: { domain: str(41), area: str(100), q: str(100), limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 }, offset: { type: 'integer', minimum: 0, default: 0 } } } },
  }, withInstance(async (inst, req) => {
    const s = await ensureSession(ctx, inst);
    if (!s) return { total: 0, items: [] };
    return s.cache.list(req.query);
  }));

  router.get('/instances/:id/areas', { schema: { params } }, withInstance(async (inst) => ({ areas: (await ensureSession(ctx, inst))?.cache.areas() ?? [] })));

  // ── Historique (REST /api/history/period, réduit à ≤ 300 points) ────────────────────────────
  router.get('/instances/:id/history', {
    schema: { params, querystring: { type: 'object', required: ['entityId'], properties: { entityId: str(150), hours: { type: 'integer', minimum: 1, maximum: 168, default: 24 } } } },
  }, withInstance(async (inst, req) => {
    const { entityId } = req.query;
    if (!isEntityId(entityId)) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
    const hours = A.validateHours(req.query.hours);
    const s = await ensureSession(ctx, inst);
    if (!s?.cache.get(entityId)) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    return { entityId, hours, ...(await createClient(inst.config, ctx).history(entityId, hours)) };
  }));

  // ── Caméra : JSON { dataUrl } (le JWT est en mémoire et la CSP n'autorise que `img-src 'self' data:`) ──
  router.get('/instances/:id/camera/:entityId/snapshot', {
    schema: { params: { type: 'object', required: ['id', 'entityId'], properties: { id: str(64), entityId: str(120) } } },
  }, withInstance(async (inst, req, reply) => {
    const { entityId } = req.params;
    if (!A.isCameraId(entityId)) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
    const s = await ensureSession(ctx, inst);
    if (!s?.cache.get(entityId)) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' }); // seules les caméras synchronisées
    reply.header('cache-control', 'private, no-store');
    return createClient(inst.config, ctx, { timeoutMs: 8000 }).snapshot(entityId);
  }));

  // ── Épingles (widget du bureau) ─────────────────────────────────────────────────────────────
  const pinBody = { type: 'object', required: ['entityId', 'category'], additionalProperties: false, properties: { entityId: str(150), label: str(60), category: { enum: A.CATEGORIES } } };
  router.post('/instances/:id/pins', { schema: { params, body: pinBody }, ...act }, withInstance(async (inst, req) => {
    const pin = A.validatePin(req.body);
    const s = await ensureSession(ctx, inst);
    if (!s?.live) throw Object.assign(new Error('not_synced'), { code: 'not_synced' });
    if (!s.cache.get(pin.entityId)) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    const pins = await upsertPin(ctx, inst.id, pin);
    await audit(ctx, inst, 'pin.add', pin.entityId, 'ok', userOf(req));
    return { pinned: pinView(pins, s.cache) };
  }));

  router.delete('/instances/:id/pins/:entityId', {
    schema: { params: { type: 'object', required: ['id', 'entityId'], properties: { id: str(64), entityId: str(150) } } }, ...act,
  }, withInstance(async (inst, req) => {
    if (!isEntityId(req.params.entityId)) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' });
    const s = await ensureSession(ctx, inst);
    const pins = await removePin(ctx, inst.id, req.params.entityId);
    await audit(ctx, inst, 'pin.remove', req.params.entityId, 'ok', userOf(req));
    return { pinned: pinView(pins, s?.cache) };
  }));

  router.put('/instances/:id/pins/order', {
    schema: { params, body: { type: 'object', required: ['entityIds'], additionalProperties: false, properties: { entityIds: { type: 'array', maxItems: 50, items: str(150) } } } }, ...act,
  }, withInstance(async (inst, req) => {
    const s = await ensureSession(ctx, inst);
    return { pinned: pinView(await reorderPins(ctx, inst.id, req.body.entityIds), s?.cache) };
  }));

  // ── Appel de service : WebSocket (call_service) ; repli REST si le WebSocket est indisponible ─
  router.post('/instances/:id/services/:domain/:service', {
    schema: {
      params: { type: 'object', required: ['id', 'domain', 'service'], properties: { id: str(64), domain: str(41), service: str(60) } },
      body: { type: 'object', required: ['entityId'], additionalProperties: false, properties: { entityId: str(150), data: { type: 'object' } } },
    }, ...act,
  }, withInstance(async (inst, req) => {
    const s = await ensureSession(ctx, inst);
    if (!s) throw Object.assign(new Error('NOT_CONNECTED'), { code: 'NOT_CONNECTED' });
    const call = A.validateCall({ domain: req.params.domain, service: req.params.service, entityId: req.body.entityId, data: req.body.data }, s.cache);
    return runService(ctx, inst, s, call, { userId: userOf(req) });
  }));

  // ── Mises à jour (entités update.*) ─────────────────────────────────────────────────────────
  const entityParams = { type: 'object', required: ['id', 'entityId'], properties: { id: str(64), entityId: str(150) } };
  router.get('/instances/:id/updates', {
    schema: { params, querystring: { type: 'object', properties: { all: { type: 'boolean', default: false } } } },
  }, withInstance(async (inst, req) => O.getUpdates(await ensureSession(ctx, inst), { all: req.query.all })));

  router.post('/instances/:id/updates/:entityId/install', {
    schema: { params: entityParams, body: { type: 'object', additionalProperties: false, properties: { backup: { type: 'boolean' }, version: str(64) } } }, ...act,
  }, withInstance(async (inst, req) => O.installUpdate(ctx, inst, await ensureSession(ctx, inst), { entityId: req.params.entityId, ...req.body }, { userId: userOf(req) })));

  router.post('/instances/:id/updates/:entityId/skip', {
    schema: { params: entityParams, body: { type: 'object', additionalProperties: false, properties: { clear: { type: 'boolean' } } } }, ...act,
  }, withInstance(async (inst, req) => O.skipUpdate(ctx, inst, await ensureSession(ctx, inst), { entityId: req.params.entityId, clear: req.body?.clear }, { userId: userOf(req) })));

  // ── Système : sauvegardes, configuration, redémarrage ───────────────────────────────────────
  router.get('/instances/:id/backups', { schema: { params } }, withInstance(async (inst) => O.listBackups(await ensureSession(ctx, inst))));
  router.post('/instances/:id/backups', { schema: { params }, ...act }, withInstance(async (inst, req) => O.createBackup(ctx, inst, await ensureSession(ctx, inst), { userId: userOf(req) })));
  router.post('/instances/:id/system/check-config', { schema: { params }, ...act }, withInstance(async (inst) => O.checkConfig(await ensureSession(ctx, inst))));
  router.post('/instances/:id/system/restart', { schema: { params }, ...act }, withInstance(async (inst, req) => O.restart(ctx, inst, await ensureSession(ctx, inst), { userId: userOf(req) })));

  // ── Automations et scripts ──────────────────────────────────────────────────────────────────
  router.get('/instances/:id/automations', { schema: { params } }, withInstance(async (inst) => O.listAutomations(await ensureSession(ctx, inst))));
  router.post('/instances/:id/automations/:entityId', {
    schema: { params: entityParams, body: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { enum: ['enable', 'disable', 'trigger', 'run'] } } } }, ...act,
  }, withInstance(async (inst, req) => O.setAutomation(ctx, inst, await ensureSession(ctx, inst), { entityId: req.params.entityId, action: req.body.action }, { userId: userOf(req) })));
}
