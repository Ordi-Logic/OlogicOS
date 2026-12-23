import * as A from './actions.js';
import * as U from './updates.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, loadUpdates, audit } from './state.js';
import { LhmError, MASK, normConfig, SCOPES, SIGNALS, SERVICE_ACTIONS } from './validate.js';

const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };

const BAD = ['invalid_input', 'invalid_target', 'invalid_auth', 'invalid_unit', 'invalid_action', 'invalid_pid', 'invalid_signal', 'invalid_scope', 'invalid_packages', 'UNKNOWN_PACKAGE', 'SECURITY_UNKNOWN', 'PARTIAL_UPGRADE'];
const CONFLICT = ['update_in_progress', 'busy', 'NOTHING_TO_DO', 'NO_AUDIT', 'PROTECTED_PROCESS'];
/** Traduit une erreur en réponse HTTP : un code, jamais le message brut ni un secret. */
export function toHttp(e) {
  if (!e?.code) throw e;
  const statusCode = BAD.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : CONFLICT.includes(e.code) ? 409 : 502;
  return Object.assign(new Error(e.code), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const wrapErr = async (fn) => { try { return await fn(); } catch (e) { throw toHttp(e); } };
  const cfgOf = (inst) => { try { return normConfig(inst.config); } catch (e) { throw toHttp(e); } };
  // Action auditée : ctx.getInstance (404 si étranger) → exécution → journal (résultat = code).
  const doAction = (name, target, fn) => async (req) => {
    const inst = await getInstance(req.params.id);
    const tgt = target(req);
    try {
      const r = await wrapErr(() => fn(inst, cfgOf(inst), req));
      await audit(ctx, inst, name, tgt, 'ok', userOf(req));
      return r;
    } catch (e) { await audit(ctx, inst, name, tgt, e.message ?? 'error', userOf(req)); throw e; }
  };

  // ── Lecture (mémoire / Mongo : aucun appel SSH) ──────────────────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    const st = stateOf(inst.id);
    const updates = await loadUpdates(ctx, inst.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id), updates: updates ? { ...updates, packages: undefined } : null, applyRun: st.applyRun };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.get('/instances/:id/updates', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, updates: await loadUpdates(ctx, inst.id), applyRun: stateOf(inst.id).applyRun };
  });

  // ── Lecture en direct (SSH) ──────────────────────────────────────────────────────────────
  router.get('/instances/:id/services', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, services: await wrapErr(() => A.listServices(ctx, cfgOf(inst))) };
  });
  router.get('/instances/:id/processes', { schema: { params, querystring: { type: 'object', properties: { sort: { enum: ['cpu', 'mem'] }, limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, processes: await wrapErr(() => A.topProcesses(ctx, cfgOf(inst), { sort: req.query.sort, limit: req.query.limit })) };
  });
  router.get('/instances/:id/services/:unit/logs', { ...act, schema: { params: { ...params, required: ['id', 'unit'], properties: { id: str(64), unit: str(255) } }, querystring: { type: 'object', properties: { lines: { type: 'integer', minimum: 1, maximum: 500, default: 50 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return wrapErr(() => A.serviceLogs(ctx, cfgOf(inst), req.params.unit, req.query.lines));
  });

  // ── Actions (admin / operator) ───────────────────────────────────────────────────────────
  router.post('/instances/:id/collect', { ...act, schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    await wrapErr(() => collect(inst, ctx, { force: true }));
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.post('/instances/:id/updates/check', { ...act, schema: { params } }, doAction('updates-check', () => 'updates', async (inst, cfg) => ({ instanceId: inst.id, updates: await U.checkUpdates(ctx, inst, cfg, { refresh: true }) })));

  router.post('/instances/:id/updates/apply', {
    ...act,
    schema: { params, body: { type: 'object', required: ['scope', 'confirm'], additionalProperties: false, properties: { scope: { enum: SCOPES }, packages: { type: 'array', maxItems: 500, items: str(128) }, confirm: { const: true } } } },
  }, async (req, reply) => {
    const inst = await getInstance(req.params.id);
    const tgt = `${req.body.scope}${req.body.packages ? `:${req.body.packages.length}` : ''}`;
    let started;
    try { started = await wrapErr(async () => U.startApply(ctx, inst, cfgOf(inst), { scope: req.body.scope, packages: req.body.packages, user: userOf(req) })); } catch (e) { await audit(ctx, inst, 'updates-apply', tgt, e.message ?? 'error', userOf(req)); throw e; }
    started.done.then((r) => audit(ctx, inst, 'updates-apply', tgt, r.ok ? 'ok' : (r.error ?? `exit:${r.code}`), userOf(req))).catch(() => {});
    return reply.code(202).send({ instanceId: inst.id, runId: started.runId, packages: started.packages });
  });

  router.post('/instances/:id/services/:unit/action', {
    ...act,
    schema: { params: { ...params, required: ['id', 'unit'], properties: { id: str(64), unit: str(255) } }, body: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { enum: SERVICE_ACTIONS } } } },
  }, doAction('service', (req) => `${req.params.unit}:${req.body.action}`, (_i, cfg, req) => A.serviceAction(ctx, cfg, req.params.unit, req.body.action)));

  router.post('/instances/:id/processes/:pid/signal', {
    ...act,
    schema: { params: { ...params, required: ['id', 'pid'], properties: { id: str(64), pid: { type: 'integer', minimum: 2, maximum: 4194304 } } }, body: { type: 'object', required: ['signal'], additionalProperties: false, properties: { signal: { enum: SIGNALS } } } },
  }, doAction('signal', (req) => `${req.params.pid}:${req.body.signal}`, (_i, cfg, req) => A.signalProcess(ctx, cfg, req.params.pid, req.body.signal)));

  // Double confirmation vérifiée côté serveur : `confirmReboot: true` ET saisie du nom d'hôte (ou du nom d'instance).
  router.post('/instances/:id/reboot', {
    ...act,
    schema: { params, body: { type: 'object', required: ['confirm', 'confirmReboot'], additionalProperties: false, properties: { confirm: str(255), confirmReboot: { const: true } } } },
  }, doAction('reboot', () => 'host', async (inst, cfg, req) => {
    const snap = await loadLatest(ctx, inst.id);
    const expected = [snap?.hostname, inst.config?.instanceName, inst.name].filter(Boolean);
    if (!expected.includes(req.body.confirm)) throw new LhmError('FORBIDDEN');
    return A.rebootHost(ctx, cfg);
  }));

  // ── Test de connexion (formulaire non enregistré) : admin uniquement ─────────────────────
  router.post('/test-connection', {
    ...admin,
    schema: { body: { type: 'object', required: ['host', 'username'], additionalProperties: false, properties: {
      instanceId: str(64), host: str(253), sshPort: { type: 'integer', minimum: 1, maximum: 65535 }, sshHostKeySha256: str(128), username: str(64),
      authType: { enum: ['password', 'privateKey'] }, password: str(512), privateKey: str(16384), sudoPassword: str(512),
    } } },
  }, async (req) => {
    const cfg = { ...req.body };
    if (cfg.instanceId) { // champs secrets vides/masqués : on réutilise ceux de l'instance, seulement si la cible est inchangée
      const stored = await getInstance(cfg.instanceId);
      const same = String(stored.config.host) === cfg.host && Number(stored.config.sshPort ?? 22) === Number(cfg.sshPort ?? 22) && String(stored.config.username) === cfg.username;
      if (same) for (const k of ['password', 'privateKey', 'sudoPassword']) if (!cfg[k] || cfg[k] === MASK) cfg[k] = stored.config[k];
      cfg.authType ??= stored.config.authType;
    }
    try { return await A.probe(cfg, ctx); } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
