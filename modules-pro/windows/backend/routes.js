import * as A from './actions.js';
import * as U from './updates.js';
import { collect } from './collector.js';
import { loadLatest, loadHistory, audit } from './state.js';
import { MASK, normConfig, SERVICE_ACTIONS } from './validate.js';

const str = (max = 255) => ({ type: 'string', maxLength: max });
const port = { type: 'integer', minimum: 1, maximum: 65535 };
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };

const STATUS = { invalid_input: 400, invalid_target: 400, invalid_auth: 400, invalid_service: 400, invalid_action: 400, AUTH_UNSUPPORTED: 400, PROTECTED_SERVICE: 403, NOT_FOUND: 404, UPDATE_IN_PROGRESS: 409, UPDATES_UNAVAILABLE: 422 };
/** Traduit une erreur en réponse HTTP : un code, jamais le message brut ni un secret. */
export function toHttp(e) {
  if (!e?.code) throw e;
  return Object.assign(new Error(e.code), { statusCode: STATUS[e.code] ?? 502 });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw toHttp(e); } };

  // ── Lecture (mémoire / Mongo : aucun appel à l'hôte) ─────────────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 1440, default: 120 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.get('/instances/:id/events', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, events: (await loadLatest(ctx, inst.id))?.events ?? [] };
  });
  router.get('/instances/:id/processes', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, processes: (await loadLatest(ctx, inst.id))?.processes ?? [] };
  });

  // ── Lecture en direct ────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/services', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, services: await wrap(() => A.listServices(ctx, normConfig(inst.config))) };
  });

  // ── Actions (admin / operator) ───────────────────────────────────────────────────────────
  router.post('/instances/:id/collect', { ...act, schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    await collect(inst, ctx, { force: true });
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });

  router.post('/:instanceId/services/:serviceName/:action', {
    ...act,
    schema: { params: { type: 'object', required: ['instanceId', 'serviceName', 'action'], properties: { instanceId: str(64), serviceName: str(256), action: { enum: SERVICE_ACTIONS } } } },
  }, async (req) => {
    const inst = await getInstance(req.params.instanceId);
    const { serviceName, action } = req.params;
    const target = `${serviceName}:${action}`;
    const log = async (result) => {
      router.audit?.(req, `windows.service.${action}`, { target: { type: 'instance', id: inst.id }, outcome: result === 'ok' ? 'success' : 'failure', meta: { service: serviceName, ...(result === 'ok' ? {} : { reason: result }) } });
      await audit(ctx, inst, 'service', target, result, userOf(req));
    };
    try {
      const r = await A.serviceAction(ctx, normConfig(inst.config), serviceName, action);
      await log('ok');
      return { instanceId: inst.id, ...r };
    } catch (e) { await log(e.code ?? 'error'); throw toHttp(e); }
  });

  // ── Mises à jour Windows et redémarrage ──────────────────────────────────────────────────
  const iparams = { type: 'object', required: ['instanceId'], properties: { instanceId: str(64) } };
  /** Action privilégiée : journal d'audit du cœur et journal du module, succès comme échec. */
  const audited = async (req, inst, action, target, fn) => {
    const log = async (result) => {
      router.audit?.(req, `windows.${action}`, { target: { type: 'instance', id: inst.id }, outcome: result === 'ok' ? 'success' : 'failure', meta: { ...(target ? { options: target } : {}), ...(result === 'ok' ? {} : { reason: result }) } });
      await audit(ctx, inst, action, target, result, userOf(req));
    };
    try { const r = await fn(); await log('ok'); return r; }
    catch (e) { await log(e.code ?? 'error'); throw toHttp(e); }
  };

  router.get('/:instanceId/updates', { schema: { params: iparams } }, async (req) => {
    const inst = await getInstance(req.params.instanceId);
    return U.view(ctx, inst.id);
  });
  router.post('/:instanceId/updates/scan', { ...act, schema: { params: iparams } }, async (req) => {
    const inst = await getInstance(req.params.instanceId);
    await wrap(() => U.scan(ctx, inst));
    return U.view(ctx, inst.id);
  });
  router.post('/:instanceId/updates/install', {
    ...admin,
    schema: { params: iparams, body: { type: 'object', additionalProperties: false, properties: { autoReboot: { type: 'boolean', default: false } } } },
  }, async (req) => {
    const inst = await getInstance(req.params.instanceId);
    const autoReboot = req.body?.autoReboot === true;
    return audited(req, inst, 'updates.install', autoReboot ? 'autoReboot' : '', () => U.install(ctx, inst, { autoReboot }));
  });
  router.post('/:instanceId/reboot', { ...admin, schema: { params: iparams } }, async (req) => {
    const inst = await getInstance(req.params.instanceId);
    return audited(req, inst, 'host.reboot', '', () => U.reboot(ctx, inst));
  });

  // ── Test de connexion (formulaire non enregistré) : admin uniquement ─────────────────────
  router.post('/test-connection', {
    ...admin,
    schema: { body: { type: 'object', required: ['host', 'username'], additionalProperties: false, properties: {
      instanceId: str(64), host: str(253), username: str(256), transport: { enum: ['winrm', 'ssh'] },
      winrmPort: port, winrmUseSsl: { type: 'boolean' }, winrmAllowInsecureCert: { type: 'boolean' }, winrmAuthType: { enum: ['ntlm', 'negotiate', 'kerberos'] },
      winrmConfigurationName: str(128), winrmCertSha256: str(128), sshPort: port, sshHostKeySha256: str(128),
      authType: { enum: ['password', 'privateKey'] }, password: str(4096), privateKey: str(32768),
    } } },
  }, async (req) => {
    const { instanceId, ...cfg } = req.body;
    if (instanceId) {
      // Secrets vides : ceux de l'instance ne sont réutilisés que si la destination ET sa protection sont inchangées.
      const stored = (await getInstance(instanceId)).config;
      const fingerprintOf = (c) => JSON.stringify([
        c.host, c.username, c.transport ?? 'winrm', Number(c.winrmPort ?? 5986), c.winrmUseSsl ?? true, c.winrmAllowInsecureCert ?? true,
        c.winrmCertSha256 || 'none', Number(c.sshPort ?? 22), c.sshHostKeySha256 || 'none',
      ]);
      cfg.authType ??= stored.authType;
      if (fingerprintOf(stored) === fingerprintOf(cfg)) for (const k of ['password', 'privateKey']) if (!cfg[k] || cfg[k] === MASK) cfg[k] = stored[k];
    }
    try { return await A.probe(cfg, ctx); } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
