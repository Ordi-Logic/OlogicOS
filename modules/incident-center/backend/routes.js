import { toPublic } from './store.js';
import { validateMaintenance, activeWindow, nextStart } from './maintenance.js';
import { validatePolicy, normalizePolicy } from './escalation.js';

const httpError = (statusCode, error, details) => Object.assign(new Error(error), { statusCode, details });
const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };
const SEV = ['info', 'warning', 'critical'];
const STATUS = ['open', 'acknowledged', 'suppressed'];
const noteBody = { type: 'object', additionalProperties: false, properties: { note: { type: 'string', maxLength: 500 } } };

export const actorLabel = (req) => req.currentUser?.displayName ?? req.currentUser?.email ?? String(req.currentUser?._id ?? 'user');

export async function createRoutes(ctx, { engine, store }) {
  const { router } = ctx;
  router.setErrorHandler((err, _req, reply) => {
    const status = err.statusCode ?? (err.validation ? 400 : 500);
    if (status >= 500) { ctx.logger.error({ code: err.code ?? 'ERR' }, 'Erreur de route'); return reply.code(500).send({ error: 'internal_error' }); }
    return reply.code(status).send({ error: err.validation ? 'invalid_request' : err.message, ...(err.details ? { details: err.details } : {}) });
  });
  const admin = { preHandler: router.requireRole('admin') };
  const operate = { preHandler: router.requireRole('admin', 'operator') };
  const audit = (kind, req, extra = {}) => ctx.events.emit('incident-center.action', { kind, by: req.currentUser ? String(req.currentUser._id) : null, ...extra }, { persist: true });

  // ── Lecture ──
  router.get('/summary', async () => engine.summary());
  router.get('/incidents', {
    schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      severity: { type: 'string', enum: SEV }, module: { type: 'string', maxLength: 64 }, status: { type: 'string', enum: STATUS }, correlated: { type: 'boolean' }, limit: { type: 'integer', minimum: 1, maximum: 500 } } } },
  }, async (req) => engine.list(req.query));
  router.get('/observing', async () => engine.observing());
  router.get('/incidents/:id', { schema: { params: idParams } }, async (req) => engine.detail(req.params.id));
  router.get('/history', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { days: { type: 'integer', minimum: 1, maximum: 365 }, limit: { type: 'integer', minimum: 1, maximum: 500 } } } } }, async (req) => {
    const since = new Date(Date.now() - (req.query.days ?? 30) * 86_400_000);
    return (await store.listResolved({ since, limit: req.query.limit ?? 200 })).map((i) => { const { timeline, ...r } = toPublic(i); return r; });
  });
  router.get('/stats', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { days: { type: 'integer', enum: [7, 30, 90] } } } } }, async (req) => engine.stats(req.query.days ?? 7));

  // ── Actions sur un incident ──
  const act = (name, fn, body = noteBody) => router.post(`/incidents/:id/${name}`, { ...operate, schema: { params: idParams, body } }, async (req) => {
    const r = await fn(req);
    audit(name, req, { incidentId: req.params.id });
    return r;
  });
  act('ack', (req) => engine.acknowledge(req.params.id, { by: actorLabel(req), note: req.body?.note }));
  act('note', (req) => engine.addNote(req.params.id, { by: actorLabel(req), note: req.body?.note }), { type: 'object', required: ['note'], additionalProperties: false, properties: { note: { type: 'string', minLength: 1, maxLength: 500 } } });
  act('snooze', (req) => engine.snooze(req.params.id, { by: actorLabel(req), minutes: req.body.minutes }), { type: 'object', required: ['minutes'], additionalProperties: false, properties: { minutes: { type: 'integer', enum: [60, 240, 1440] } } });
  act('triage', (req) => engine.retriage(req.params.id), { type: 'object', additionalProperties: false });
  act('resolve', (req) => engine.resolve(req.params.id, { by: actorLabel(req), note: req.body?.note }));

  // ── Maintenances ──
  const viewM = (m) => { const v = toPublic(m); return { ...v, state: engine.maintenanceState(m), nextStart: nextStart(m) ? new Date(nextStart(m)).toISOString() : null, activeUntil: activeWindow(m) ? new Date(activeWindow(m).end).toISOString() : null }; };
  const maintBody = { type: 'object', additionalProperties: false, required: ['name', 'kind'], properties: {
    name: { type: 'string', maxLength: 120 }, reason: { type: 'string', maxLength: 200 }, kind: { type: 'string', enum: ['once', 'recurring'] }, enabled: { type: 'boolean' },
    target: { type: 'object', additionalProperties: false, properties: { moduleId: { type: 'string', maxLength: 128 }, instanceId: { type: 'string', maxLength: 128 }, entityId: { type: 'string', maxLength: 128 } } },
    start: { type: 'string', maxLength: 40 }, end: { type: 'string', maxLength: 40 },
    recurrence: { type: 'object', additionalProperties: false, properties: { daysOfWeek: { type: 'array', maxItems: 7, items: { type: 'integer' } }, startTime: { type: 'string', maxLength: 5 }, durationMin: { type: 'integer' } } },
  } };
  const clean = (b) => ({ name: b.name.trim(), reason: b.reason ?? '', kind: b.kind, enabled: b.enabled !== false, target: Object.fromEntries(Object.entries(b.target ?? {}).filter(([, v]) => v)),
    ...(b.kind === 'once' ? { start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() } : { recurrence: b.recurrence }) });
  const checked = (b) => { const errors = validateMaintenance(b); if (errors.length) throw httpError(400, 'invalid_maintenance', errors); return clean(b); };

  router.get('/maintenances', async () => (await store.listMaintenances()).map(viewM).sort((a, b) => (a.state === 'active' ? -1 : 1) - (b.state === 'active' ? -1 : 1)));
  router.post('/maintenances', { ...operate, schema: { body: maintBody } }, async (req) => {
    const doc = await engine.createMaintenance({ ...checked(req.body), createdBy: actorLabel(req) });
    audit('maintenance_create', req, { maintenanceId: doc.id });
    return viewM(await store.getMaintenance(doc.id));
  });
  router.post('/maintenances/quick', { ...operate, schema: { body: { type: 'object', required: ['durationMinutes'], additionalProperties: false, properties: {
    moduleId: { type: 'string', maxLength: 64 }, instanceId: { type: 'string', maxLength: 64 }, entityId: { type: 'string', maxLength: 128 }, durationMinutes: { type: 'integer', minimum: 1, maximum: 1440 }, reason: { type: 'string', maxLength: 200 } } } } }, async (req) => {
    const b = req.body; const start = new Date(engine.now()); const end = new Date(start.getTime() + b.durationMinutes * 60_000);
    const target = Object.fromEntries(['moduleId', 'instanceId', 'entityId'].map((k) => [k, b[k]]).filter(([, v]) => v));
    const m = { name: `${target.moduleId ?? '*'}${target.instanceId ? `/${target.instanceId}` : ''}`.slice(0, 120), reason: b.reason ?? '', kind: 'once', start: start.toISOString(), end: end.toISOString(), target };
    const errors = validateMaintenance(m); if (errors.length) throw httpError(400, 'invalid_maintenance', errors);
    const doc = await engine.createMaintenance({ ...clean(m), createdBy: actorLabel(req) });
    audit('maintenance_quick', req, { maintenanceId: doc.id });
    return viewM(await store.getMaintenance(doc.id));
  });
  router.put('/maintenances/:id', { ...operate, schema: { params: idParams, body: maintBody } }, async (req) => {
    const prev = await store.getMaintenance(req.params.id); if (!prev) throw httpError(404, 'maintenance_not_found');
    const doc = { ...prev, ...checked(req.body), _id: prev._id };
    if (doc.kind === 'once') delete doc.recurrence; else { delete doc.start; delete doc.end; }
    await store.saveMaintenance(doc);
    audit('maintenance_update', req, { maintenanceId: doc._id });
    return viewM(doc);
  });
  router.delete('/maintenances/:id', { ...operate, schema: { params: idParams } }, async (req) => {
    if (!(await store.getMaintenance(req.params.id))) throw httpError(404, 'maintenance_not_found');
    await store.deleteMaintenance(req.params.id);
    audit('maintenance_delete', req, { maintenanceId: req.params.id });
    return { ok: true };
  });

  // ── Politiques d'escalade (admin) ──
  const policyBody = { type: 'object', additionalProperties: false, required: ['name', 'steps'], properties: {
    name: { type: 'string', maxLength: 120 }, enabled: { type: 'boolean' }, priority: { type: 'integer', minimum: 0, maximum: 1000 }, lang: { type: 'string', enum: ['fr', 'en'] }, notifyOnResolve: { type: 'boolean' },
    match: { type: 'object', additionalProperties: false, properties: { modules: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 64 } }, instanceIds: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 64 } }, minSeverity: { type: 'string', enum: SEV } } },
    steps: { type: 'array', maxItems: 6, items: { type: 'object', additionalProperties: false, properties: { afterMin: { type: 'integer' }, channel: { type: 'string' }, integrationId: { type: 'string', maxLength: 64 }, to: { type: 'string', maxLength: 500 }, onlySeverity: { type: 'string' } } } },
  } };
  /** Fonctionnalité de licence (`ctx.license`, permission license:read) : 402 si l'édition ne l'inclut pas. Jamais appliqué à la supervision existante. */
  const needs = (feature) => async (_req, reply) => {
    if (ctx.license && !ctx.license.hasFeature(feature)) {
      return reply.code(402).send({ error: 'LICENSE_FEATURE_REQUIRED', message: 'LICENSE_FEATURE_REQUIRED', feature, edition: ctx.license.getStatus().edition });
    }
  };
  const checkedPolicy = (b) => { const errors = validatePolicy(b); if (errors.length) throw httpError(400, 'invalid_policy', errors); return normalizePolicy(b); };
  router.get('/policies', async () => (await store.listPolicies()).map(toPublic));
  router.post('/policies', { preHandler: [router.requireRole('admin'), needs('incident-escalation')], schema: { body: policyBody } }, async (req) => {
    const doc = { ...checkedPolicy(req.body), _id: store.newId(), createdAt: new Date() };
    await store.savePolicy(doc); audit('policy_create', req, { policyId: doc._id });
    return toPublic(doc);
  });
  router.put('/policies/:id', { preHandler: [router.requireRole('admin'), needs('incident-escalation')], schema: { params: idParams, body: policyBody } }, async (req) => {
    const prev = await store.getPolicy(req.params.id); if (!prev) throw httpError(404, 'policy_not_found');
    const doc = { ...prev, ...checkedPolicy(req.body), _id: prev._id, updatedAt: new Date() };
    await store.savePolicy(doc); audit('policy_update', req, { policyId: doc._id });
    return toPublic(doc);
  });
  router.delete('/policies/:id', { ...admin, schema: { params: idParams } }, async (req) => {
    if (!(await store.getPolicy(req.params.id))) throw httpError(404, 'policy_not_found');
    await store.deletePolicy(req.params.id); audit('policy_delete', req, { policyId: req.params.id });
    return { ok: true };
  });
}
