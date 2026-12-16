import { collect } from './collect.js';
import { slowData } from './cli.js';
import * as A from './actions.js';
import * as M from './models.js';
import { stateOf, loadLatest, loadNetwork, loadHistory, audit, modelInUse } from './state.js';
import { NetError, OS_FAMILIES, PROTOCOL_PRIORITIES } from './validate.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const params = { type: 'object', required: ['id'], properties: { id: str(64) } };
const modelParams = { type: 'object', required: ['modelId'], properties: { modelId: str(64) } };

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
export function toHttp(e) {
  if (!(e instanceof NetError) && !e?.code) throw e;
  const bad = ['invalid_input', 'invalid_target', 'invalid_model', 'invalid_template', 'UNKNOWN_INTERFACE', 'UNKNOWN_POOL'];
  const conflict = ['UNSUPPORTED', 'CLI_UNAVAILABLE', 'CONFLICT', 'BUILTIN_READONLY', 'MODEL_IN_USE', 'MODEL_NOT_FOUND'];
  const statusCode = bad.includes(e.code) ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : conflict.includes(e.code) ? 409 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode, ...(e.details ? { details: e.details } : {}) });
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
  const live = async (req, pick) => {
    const inst = await getInstance(req.params.id);
    return wrapErr(async () => {
      const { cfg, model, driver } = await A.context(inst, ctx);
      const slow = await slowData(inst, cfg, model, driver, ctx, { force: req.query?.refresh === true });
      return { instanceId: inst.id, ...pick(slow) };
    });
  };

  // ── Lecture (mémoire / Mongo, aucun appel équipement sauf jeu « lent » mis en cache) ───────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, snapshot: await loadLatest(ctx, inst.id) };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  const q = { type: 'object', properties: { refresh: { type: 'boolean' } } };
  router.get('/instances/:id/vlans', { schema: { params, querystring: q } }, (req) => live(req, (s) => ({ vlans: s.vlans?.ok ? s.vlans.v : [], error: s.vlans?.ok ? null : s.vlans?.code ?? null })));
  router.get('/instances/:id/mac', { schema: { params, querystring: q } }, (req) => live(req, (s) => ({ entries: s.mac?.ok ? s.mac.v : [], error: s.mac?.ok ? null : s.mac?.code ?? null })));
  router.get('/instances/:id/routing', { schema: { params, querystring: q } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, routing: (await loadLatest(ctx, inst.id))?.routing ?? null };
  });
  const network = async (req) => {
    const inst = await getInstance(req.params.id);
    let net = await loadNetwork(ctx, inst.id);
    if ((!net || req.query?.refresh === true) && inst.enabled) { await collect(inst, ctx, { force: true }); net = await loadNetwork(ctx, inst.id); }
    return { inst, net };
  };
  router.get('/instances/:id/dhcp', { schema: { params, querystring: q } }, async (req) => {
    const { inst, net } = await network(req);
    const dhcp = !!net?.capabilities?.dhcpServer;
    return { instanceId: inst.id, capabilities: net?.capabilities ?? null, at: net?.at ?? null, pools: dhcp ? net.pools : [], bindings: dhcp ? net.bindings : [], conflicts: dhcp ? net.conflicts : [] };
  });
  router.get('/instances/:id/endpoints', { schema: { params, querystring: q } }, async (req) => {
    const { inst, net } = await network(req);
    return { instanceId: inst.id, capabilities: net?.capabilities ?? null, at: net?.at ?? null, endpoints: net?.endpoints ?? [], arp: net?.arp ?? [], excludedPorts: net?.excludedPorts ?? [] };
  });
  router.get('/instances/:id/neighbors', { schema: { params, querystring: q } }, async (req) => {
    const { inst, net } = await network(req);
    return { instanceId: inst.id, capabilities: { lldp: !!net?.capabilities?.lldp, cdp: !!net?.capabilities?.cdp }, at: net?.at ?? null, neighbors: net?.neighbors ?? [], uplinkPorts: net?.uplinkPorts ?? [] };
  });
  router.get('/instances/:id/running-config', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, ...(await wrapErr(() => A.runningConfig(inst, ctx))) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await getInstance(req.params.id);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Actions (admin/operator ; audit + événement persisté) ───────────────────────────────────
  const ifaceBody = { type: 'object', required: ['interface', 'action'], additionalProperties: false, properties: { interface: str(32), action: { type: 'string', enum: ['enable', 'disable', 'vlan', 'poe-cycle'] }, vlan: { type: 'integer', minimum: 1, maximum: 4094 }, seconds: { type: 'integer', minimum: 1, maximum: 30 } } };
  router.post('/instances/:id/interface', { schema: { params, body: ifaceBody }, ...act },
    doAction('interface', (req) => `${req.body.interface}:${req.body.action}`, (inst, req) => A.interfaceAction(inst, ctx, { iface: req.body.interface, action: req.body.action, vlan: req.body.vlan, seconds: req.body.seconds })));
  // DHCP : écriture déléguée au pilote du modèle (UNSUPPORTED → 409 si le modèle / la config n'a pas de serveur DHCP).
  const ipBody = { type: 'object', required: ['ip'], additionalProperties: false, properties: { ip: str(15) } };
  router.post('/instances/:id/dhcp/clear-binding', { schema: { params, body: ipBody }, ...act },
    doAction('dhcp-clear-binding', (req) => req.body.ip, (inst, req) => A.dhcpClearBinding(inst, ctx, { ip: req.body.ip })));
  router.post('/instances/:id/dhcp/reserve', { schema: { params, body: { type: 'object', required: ['ip', 'mac'], additionalProperties: false, properties: { ip: str(15), mac: str(17), hostname: str(32), save: { type: 'boolean' } } } }, ...act },
    doAction('dhcp-reserve', (req) => req.body.ip, (inst, req) => A.dhcpReserve(inst, ctx, req.body)));
  router.post('/instances/:id/dhcp/clear-conflicts', { schema: { params }, ...act }, doAction('dhcp-clear-conflicts', () => 'conflicts', (inst) => A.dhcpClearConflicts(inst, ctx)));
  router.post('/instances/:id/save', { schema: { params }, ...act }, doAction('save', () => 'config', (inst) => A.saveConfig(inst, ctx)));

  // ── Test de connexion (formulaire non enregistré) : admin uniquement (contacte un hôte saisi) ────
  router.post('/test-connection', {
    ...admin,
    schema: { body: { type: 'object', required: ['host', 'modelId'], additionalProperties: false, properties: {
      instanceId: str(64), host: str(253), modelId: str(64), protocolPriority: { type: 'string', enum: PROTOCOL_PRIORITIES }, sshPort: { type: 'integer', minimum: 1, maximum: 65535 }, telnetPort: { type: 'integer', minimum: 1, maximum: 65535 }, snmpPort: { type: 'integer', minimum: 1, maximum: 65535 },
      username: str(64), password: str(256), enablePassword: str(256), snmpVersion: { type: 'string', enum: ['v2c', 'v3'] }, snmpCommunity: str(256),
      snmpV3User: str(64), snmpV3Level: str(20), snmpV3AuthKey: str(256), snmpV3PrivKey: str(256), sshHostKeySha256: str(128),
    } } },
  }, async (req) => {
    const cfg = { ...req.body };
    const blank = (v) => !v || v === MASK;
    if (cfg.instanceId) { // champs masqués/vides : on réutilise ceux de l'instance stockée
      const stored = await getInstance(cfg.instanceId);
      // Les secrets stockés ne sont réutilisés que si la cible (hôte et ports) n'a pas changé.
      const s = stored.config;
      const samePort = (k, def) => Number(cfg[k] ?? s[k] ?? def) === Number(s[k] ?? def);
      if (cfg.host !== s.host || !samePort('sshPort', 22) || !samePort('telnetPort', 23) || !samePort('snmpPort', 161)) return { ok: false, error: 'invalid_input' };
      for (const k of ['username', 'password', 'enablePassword', 'snmpCommunity', 'snmpV3AuthKey', 'snmpV3PrivKey']) if (blank(cfg[k])) cfg[k] = stored.config[k];
    }
    try { return await A.probe(cfg, ctx); } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });

  // ── Gestionnaire de modèles (lecture : tout rôle ; écriture : admin) ───────────────────────────
  router.get('/models', async () => ({ models: await M.listModels(ctx) }));
  router.get('/models/:modelId', { schema: { params: modelParams } }, async (req) => {
    const m = await M.getModel(ctx, req.params.modelId);
    if (!m) throw toHttp(new NetError('NOT_FOUND'));
    return m;
  });
  const modelBody = { type: 'object', additionalProperties: true };
  router.post('/models', { schema: { body: modelBody }, ...admin }, async (req, reply) => { const m = await wrapErr(() => M.createModel(ctx, req.body)); reply.code(201); return m; });
  router.put('/models/:modelId', { schema: { params: modelParams, body: modelBody }, ...admin }, (req) => wrapErr(() => M.updateModel(ctx, req.params.modelId, req.body)));
  router.delete('/models/:modelId', { schema: { params: modelParams }, ...admin }, (req) => wrapErr(() => M.deleteModel(ctx, req.params.modelId, { inUse: (id) => modelInUse(ctx, id) })));
  router.post('/models/:modelId/clone', { schema: { params: modelParams, body: { type: 'object', required: ['modelId'], additionalProperties: false, properties: { modelId: str(64), modelName: str(80) } } }, ...admin },
    async (req, reply) => { const m = await wrapErr(() => M.cloneModel(ctx, req.params.modelId, req.body.modelId, req.body.modelName)); reply.code(201); return m; });
  router.get('/meta', async () => ({ osFamilies: OS_FAMILIES }));
}
