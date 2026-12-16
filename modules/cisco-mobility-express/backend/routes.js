import * as A from './actions.js';
import * as P from './parsers.js';
import { withSession } from './session.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import { CmeError, checkMac, normConfig, redactConfig } from './validate.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const apParams = { type: 'object', required: ['id', 'name'], properties: { id: str(64), name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$' } } };

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
export function toHttp(e) {
  if (!(e instanceof CmeError) && !e?.code) throw e;
  const bad = ['invalid_input', 'invalid_target'];
  const conflict = ['MASTER_CONFIRM', 'AP_UNAVAILABLE', 'NOT_READY'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : conflict.includes(e.code) ? 409 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const admin = { preHandler: router.requireRole('admin') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const wrapErr = async (fn) => { try { return await fn(); } catch (e) { throw toHttp(e); } };
  const doAction = (name, target, fn) => async (req) => {
    const inst = await getInstance(req.params.id);
    const tgt = target(req);
    try {
      const r = await wrapErr(() => fn(inst, req));
      await audit(ctx, inst, name, tgt, 'ok', userOf(req));
      return r;
    } catch (e) { await audit(ctx, inst, name, tgt, e.message ?? 'error', userOf(req)); throw e; }
  };
  const snapshotOf = async (req) => {
    const inst = await getInstance(req.params.id);
    return { inst, snap: await loadLatest(ctx, inst.id) };
  };

  // ── Lecture (mémoire / Mongo, aucun appel au contrôleur) ───────────────────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const { inst, snap } = await snapshotOf(req);
    return { instanceId: inst.id, snapshot: snap };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.get('/instances/:id/aps', { schema: { params } }, async (req) => {
    const { inst, snap } = await snapshotOf(req);
    return { instanceId: inst.id, aps: snap?.aps ?? [] };
  });
  router.get('/instances/:id/wlans', { schema: { params } }, async (req) => {
    const { inst, snap } = await snapshotOf(req);
    return { instanceId: inst.id, wlans: snap?.wlans ?? [] };
  });
  router.get('/instances/:id/clients', { schema: { params, querystring: { type: 'object', properties: { ap: str(32), ssid: str(32), band: { type: 'string', enum: ['2.4', '5'] }, q: str(64) } } } }, async (req) => {
    const { inst, snap } = await snapshotOf(req);
    const { ap, ssid, band, q } = req.query; const needle = q?.toLowerCase();
    const clients = (snap?.clients ?? []).filter((c) => (!ap || c.ap === ap) && (!ssid || c.ssid === ssid) && (!band || c.band === band)
      && (!needle || [c.mac, c.ip, c.hostname, c.username].some((v) => v?.toLowerCase().includes(needle))));
    return { instanceId: inst.id, clients };
  });
  // Détail complet d'un client : lecture en direct (un `show client detail`), valeurs de l'équipement uniquement.
  router.get('/instances/:id/clients/:mac', { schema: { params: { type: 'object', required: ['id', 'mac'], properties: { id: str(64), mac: str(17) } } }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    return wrapErr(async () => {
      const mac = checkMac(req.params.mac);
      const raw = await withSession(normConfig(inst.config), ctx, undefined, (s) => s.run(`show client detail ${mac}`));
      return { instanceId: inst.id, mac, detail: P.parseClientDetail(raw), raw: redactConfig(raw).slice(0, 8000) };
    });
  });
  router.get('/instances/:id/console', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, ...(await wrapErr(() => A.consoleInfo(inst, ctx))) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Actions (admin/operator ; audit + événement persisté) ───────────────────────────────────
  router.post('/instances/:id/wlans/:wlanId/state', {
    schema: { params: { type: 'object', required: ['id', 'wlanId'], properties: { id: str(64), wlanId: { type: 'integer', minimum: 1, maximum: 512 } } }, body: { type: 'object', required: ['enabled'], additionalProperties: false, properties: { enabled: { type: 'boolean' } } } }, ...act,
  }, doAction('wlan', (req) => `${req.params.wlanId}:${req.body.enabled ? 'enable' : 'disable'}`, (inst, req) => A.setWlan(inst, ctx, { wlanId: req.params.wlanId, enabled: req.body.enabled })));
  router.post('/instances/:id/aps/:name/led', {
    schema: { params: apParams, body: { type: 'object', additionalProperties: false, properties: { seconds: { type: 'integer', minimum: 1, maximum: 300 } } } }, ...act,
  }, doAction('led', (req) => req.params.name, (inst, req) => A.flashLed(inst, ctx, { name: req.params.name, seconds: req.body?.seconds })));
  router.post('/instances/:id/aps/:name/reboot', {
    schema: { params: apParams, body: { type: 'object', additionalProperties: false, properties: { confirmMaster: { type: 'boolean' } } } }, ...act,
  }, doAction('reboot', (req) => req.params.name, (inst, req) => A.rebootAp(inst, ctx, { name: req.params.name, confirmMaster: req.body?.confirmMaster })));
  router.post('/instances/:id/aps/:name/radio', {
    schema: { params: apParams, body: { type: 'object', required: ['slot'], additionalProperties: false, properties: {
      slot: { type: 'integer', minimum: 0, maximum: 1 },
      txPowerLevel: { anyOf: [{ type: 'integer', minimum: 1, maximum: 8 }, { type: 'string', enum: ['auto'] }] },
      channel: { anyOf: [{ type: 'integer', minimum: 1, maximum: 165 }, { type: 'string', enum: ['auto'] }] },
    } } }, ...act,
  }, doAction('radio', (req) => `${req.params.name}:${req.body.slot}`, (inst, req) => A.setRadio(inst, ctx, { name: req.params.name, ...req.body })));
  router.post('/instances/:id/clients/:mac/deauth', {
    schema: { params: { type: 'object', required: ['id', 'mac'], properties: { id: str(64), mac: str(17) } } }, ...act,
  }, doAction('deauth', (req) => req.params.mac, (inst, req) => A.deauthClient(inst, ctx, { mac: req.params.mac })));
  router.post('/instances/:id/save', { schema: { params }, ...act }, doAction('save', () => 'config', (inst) => A.saveConfig(inst, ctx)));

  // ── Test de connexion (formulaire non enregistré) : admin uniquement (contacte un hôte saisi) ────
  router.post('/test-connection', {
    ...admin,
    schema: { body: { type: 'object', required: ['host'], additionalProperties: false, properties: {
      instanceId: str(64), host: str(253), sshPort: { type: 'integer', minimum: 1, maximum: 65535 }, sshHostKeySha256: str(128), username: str(64), password: str(256),
    } } },
  }, async (req) => {
    const cfg = { ...req.body };
    if (cfg.instanceId) { // champs masqués/vides : on réutilise ceux de l'instance stockée
      const stored = await getInstance(cfg.instanceId);
      // Les identifiants stockés ne sont réutilisés que si la cible (hôte, port) n'a pas changé.
      if (cfg.host !== stored.config.host || Number(cfg.sshPort ?? 22) !== Number(stored.config.sshPort ?? 22)) return { ok: false, error: 'invalid_input' };
      for (const k of ['username', 'password']) if (!cfg[k] || cfg[k] === MASK) cfg[k] = stored.config[k];
    }
    try { return await A.probe(cfg, ctx); } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
