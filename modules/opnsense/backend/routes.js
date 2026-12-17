import { createClient, OpnError } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit } from './state.js';
import * as A from './actions.js';
import * as F from './firmware.js';
import { refreshCapabilities, detectInstalledPlugins, capsOf, requirePlugin } from './plugins.js';
import * as Acme from './acme.js';
import * as Haproxy from './haproxy.js';
import * as Nginx from './nginx.js';

const MASK = '********';
const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 64 } } };
const withParams = (extra) => ({ type: 'object', required: ['id', ...Object.keys(extra)], properties: { ...params.properties, ...Object.fromEntries(Object.keys(extra).map((k) => [k, { type: 'string', maxLength: 64 }])) } });
const str = (max = 255) => ({ type: 'string', maxLength: max });
const ruleBody = { type: 'object', additionalProperties: false, properties: { enabled: { type: 'boolean' }, action: str(8), interface: str(100), direction: str(4), ipprotocol: str(5), protocol: str(16), source_net: str(128), source_port: str(64), destination_net: str(128), destination_port: str(64), description: str(255) } };
const aliasBody = { type: 'object', additionalProperties: false, properties: { enabled: { type: 'boolean' }, name: str(32), type: str(8), description: str(255), content: { type: 'array', maxItems: 1000, items: str(255) } } };

// Traduit une erreur OPNsense en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const statusCode = e.code === 'VALIDATION' || e.code === 'CONFIGTEST_FAILED' ? 422 : ['AMBIGUOUS', 'IN_USE', 'EXISTS', 'BUSY', 'NO_UPDATES', 'MAJOR_ONLY', 'CHECK_REQUIRED', 'CHECK_FAILED'].includes(e.code) ? 409 : e.code === 'invalid_input' || e.code === 'invalid_target' || e.code === 'confirmation_required' ? 400 : e.code === 'NOT_FOUND' || e.code === 'NOT_INSTALLED' ? 404 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode, ...(e.fields ? { details: e.fields } : e.detail ? { details: [e.detail] } : {}) });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const forInst = async (req) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
    return inst;
  };
  const apiOf = (inst) => createClient(inst.config, ctx);
  // Le cœur ne sérialise que `message` : quand l'erreur porte des détails (champs en échec, sortie de configtest),
  // la réponse est émise ici, avec `details`, sans jamais inclure de valeur saisie ni de secret.
  const run = (fn) => async (req, reply) => {
    const inst = await forInst(req);
    try { return await fn(apiOf(inst), req, inst); } catch (e) {
      if (!(e instanceof OpnError)) throw e;
      const h = toHttp(e);
      if (h.details) return reply.code(h.statusCode).send({ statusCode: h.statusCode, error: h.message, message: h.message, details: h.details });
      throw h;
    }
  };
  const doAction = (name, fn, target = () => '') => run(async (api, req, inst) => {
    try {
      const r = await fn(api, req, inst);
      await audit(ctx, inst, name, target(req), 'ok', req.currentUser && String(req.currentUser._id ?? req.currentUser.id));
      return r;
    } catch (e) {
      await audit(ctx, inst, name, target(req), e.code ?? 'error', req.currentUser && String(req.currentUser._id ?? req.currentUser.id));
      throw e;
    }
  });
  const cfgPending = new Set(); // `${instance}:${plugin}` : configuration modifiée mais pas encore appliquée (haproxy / nginx)
  const pending = new Set(); // instances avec règles/alias modifiés non appliqués (informatif)

  // ── Instantané & historique (mémoire/Mongo, aucun appel OPNsense) ───────────────────────────
  router.get('/instances/:id/latest', { schema: { params } }, async (req) => {
    const inst = await forInst(req);
    const snap = await loadLatest(ctx, inst.id);
    return { instanceId: inst.id, snapshot: snap, pendingChanges: pending.has(inst.id) };
  });
  router.get('/instances/:id/history', { schema: { params, querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 120, default: 60 } } } } }, async (req) => {
    const inst = await forInst(req);
    return { instanceId: inst.id, samples: await loadHistory(ctx, inst.id, req.query.limit) };
  });
  router.post('/instances/:id/refresh', { schema: { params }, ...act }, async (req) => {
    const inst = await forInst(req);
    if (!inst.enabled) throw Object.assign(new Error('Instance désactivée'), { statusCode: 409 });
    const r = await collect(inst, ctx, { force: true });
    return { status: r.status, snapshot: stateOf(inst.id).snapshot };
  });

  // ── Lectures live ───────────────────────────────────────────────────────────────────────────
  router.get('/instances/:id/arp', { schema: { params } }, run((api) => A.listArp(api)));
  router.get('/instances/:id/leases', { schema: { params } }, run((api) => A.listLeases(api)));
  router.get('/instances/:id/rules', { schema: { params, querystring: { type: 'object', properties: { search: str(100), limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 }, page: { type: 'integer', minimum: 1, default: 1 } } } } },
    run((api, req) => A.listRules(api, req.query)));
  router.get('/instances/:id/aliases', { schema: { params } }, run((api) => A.listAliases(api)));
  router.get('/instances/:id/services', { schema: { params } }, run((api) => A.listServices(api)));
  router.get('/instances/:id/logs', { schema: { params } }, run((api) => A.listLogs(api)));
  router.get('/instances/:id/firmware', { schema: { params } }, run(async (api, _req, inst) => F.syncSnapshot(stateOf(inst.id), await F.getStatus(api))));
  // admin/operator : le journal OPNsense peut citer le miroir configuré (clé d'abonnement Business).
  router.get('/instances/:id/firmware/progress', { schema: { params }, ...act }, run((api) => F.getProgress(api, { withLog: true })));

  // ── Actions (admin/operator ; audit + événement persisté) ───────────────────────────────────
  router.post('/instances/:id/rules/:uuid/toggle', { schema: { params: withParams({ uuid: 1 }), body: { type: 'object', required: ['enabled'], additionalProperties: false, properties: { enabled: { type: 'boolean' } } } }, ...act },
    doAction('rule.toggle', async (api, req, inst) => { const r = await A.toggleRule(api, req.params.uuid, req.body.enabled); pending.add(inst.id); return r; }, (req) => req.params.uuid));
  router.post('/instances/:id/rules', { schema: { params, body: ruleBody }, ...act },
    doAction('rule.create', async (api, req, inst) => { const r = await A.createRule(api, req.body); pending.add(inst.id); return r; }, () => 'new'));
  router.put('/instances/:id/rules/:uuid', { schema: { params: withParams({ uuid: 1 }), body: ruleBody }, ...act },
    doAction('rule.update', async (api, req, inst) => { const r = await A.updateRule(api, req.params.uuid, req.body); pending.add(inst.id); return r; }, (req) => req.params.uuid));
  router.post('/instances/:id/rules/apply', { schema: { params }, ...act },
    doAction('rule.apply', async (api, _req, inst) => { const r = await A.applyRules(api); pending.delete(inst.id); return r; }));
  router.post('/instances/:id/aliases', { schema: { params, body: aliasBody }, ...act },
    doAction('alias.create', async (api, req, inst) => { const r = await A.createAlias(api, req.body); pending.add(inst.id); return r; }, (req) => req.body.name));
  router.put('/instances/:id/aliases/:uuid', { schema: { params: withParams({ uuid: 1 }), body: aliasBody }, ...act },
    doAction('alias.update', async (api, req, inst) => { const r = await A.updateAlias(api, req.params.uuid, req.body); pending.add(inst.id); return r; }, (req) => req.params.uuid));
  router.post('/instances/:id/aliases/apply', { schema: { params }, ...act },
    doAction('alias.apply', async (api, _req, inst) => { const r = await A.applyAliases(api); pending.delete(inst.id); return r; }));
  router.post('/instances/:id/services/:name/:action', { schema: { params: withParams({ name: 1, action: 1 }) }, ...act },
    doAction('service', (api, req) => A.serviceAction(api, req.params.name, req.params.action), (req) => `${req.params.name}:${req.params.action}`));
  // `slow` porte l'état firmware du snapshot (relu toutes les 5 min) : on l'invalide pour que la prochaine collecte le relise.
  router.post('/instances/:id/firmware/check', { schema: { params }, ...act }, doAction('firmware.check', async (api, _req, inst) => { const r = await F.startCheck(api); stateOf(inst.id).slow = null; return r; }));
  router.post('/instances/:id/firmware/update', { schema: { params, body: { type: 'object', required: ['confirm'], additionalProperties: false, properties: { confirm: str(16) } } }, ...act },
    doAction('firmware.update', async (api, req, inst) => {
      if (req.body.confirm !== 'UPDATE') throw new OpnError('confirmation_required', 400);
      const r = await F.startUpdate(api);
      stateOf(inst.id).slow = null;
      return r;
    }));
  router.post('/instances/:id/reboot', { schema: { params, body: { type: 'object', required: ['confirm'], additionalProperties: false, properties: { confirm: str(16) } } }, ...act },
    doAction('reboot', (api, req) => A.reboot(api, req.body.confirm)));

  // ── Plugins (os-acme-client, os-haproxy, os-nginx) : uniquement si détectés sur l'instance ───
  const plug = (key, fn) => run((api, req, inst) => { requirePlugin(stateOf(inst.id), key); return fn(api, req, inst); });
  const plugAct = (key, name, fn, target) => doAction(name, (api, req, inst) => { requirePlugin(stateOf(inst.id), key); return fn(api, req, inst); }, target);
  const uuidP = withParams({ uuid: 1 });
  const enabledBody = { type: 'object', required: ['enabled'], additionalProperties: false, properties: { enabled: { type: 'boolean' } } };

  router.get('/instances/:id/capabilities', { schema: { params } }, run(async (api, _req, inst) => {
    const st = stateOf(inst.id);
    await refreshCapabilities(api, st);
    return { instanceId: inst.id, capabilities: capsOf(st) };
  }));
  router.post('/instances/:id/capabilities/detect', { schema: { params }, ...act }, run(async (api, _req, inst) => {
    const st = stateOf(inst.id);
    await refreshCapabilities(api, st, { force: true });
    return { instanceId: inst.id, capabilities: capsOf(st) };
  }));

  // ACME
  router.get('/instances/:id/acme/certificates', { schema: { params } }, plug('acme', (api) => Acme.listCertificates(api).then((certificates) => ({ certificates }))));
  router.get('/instances/:id/acme/accounts', { schema: { params } }, plug('acme', (api) => Acme.listAccounts(api).then((accounts) => ({ accounts }))));
  router.get('/instances/:id/acme/automations', { schema: { params } }, plug('acme', (api) => Acme.listAutomations(api).then((automations) => ({ automations }))));
  router.post('/instances/:id/acme/certificates/:uuid/renew', { schema: { params: uuidP }, ...act }, plugAct('acme', 'acme.renew', (api, req) => Acme.renewCertificate(api, req.params.uuid), (req) => req.params.uuid));
  router.post('/instances/:id/acme/certificates/:uuid/toggle', { schema: { params: uuidP, body: enabledBody }, ...act }, plugAct('acme', 'acme.toggle', (api, req) => Acme.toggleCertificate(api, req.params.uuid, req.body.enabled), (req) => req.params.uuid));
  router.post('/instances/:id/acme/renew-all', { schema: { params }, ...act }, plugAct('acme', 'acme.renewAll', (api) => Acme.renewAll(api)));

  // HAProxy
  router.get('/instances/:id/haproxy/frontends', { schema: { params } }, plug('haproxy', (api) => Haproxy.listFrontends(api).then((frontends) => ({ frontends }))));
  router.get('/instances/:id/haproxy/backends', { schema: { params } }, plug('haproxy', (api) => Haproxy.listBackends(api).then((backends) => ({ backends }))));
  router.get('/instances/:id/haproxy/servers', { schema: { params } }, plug('haproxy', (api) => Haproxy.listServers(api).then((servers) => ({ servers }))));
  router.get('/instances/:id/haproxy/status', { schema: { params } }, plug('haproxy', async (api) => ({ status: await Haproxy.getStatus(api), counters: await Haproxy.getCounters(api).catch(() => null) })));
  for (const [seg, kind] of [['frontends', 'Frontend'], ['backends', 'Backend'], ['servers', 'Server']]) {
    router.post(`/instances/:id/haproxy/${seg}/:uuid/toggle`, { schema: { params: uuidP, body: enabledBody }, ...act },
      plugAct('haproxy', `haproxy.${seg}.toggle`, (api, req) => Haproxy.toggle(api, kind, req.params.uuid, req.body.enabled), (req) => req.params.uuid));
  }
  router.post('/instances/:id/haproxy/configtest', { schema: { params }, ...act }, plug('haproxy', (api) => Haproxy.configtest(api)));
  router.post('/instances/:id/haproxy/apply', { schema: { params }, ...act }, plugAct('haproxy', 'haproxy.apply', async (api, _req, inst) => { const r = await Haproxy.applyHaproxy(api); cfgPending.delete(`${inst.id}:haproxy`); return r; }));

  // Nginx
  router.get('/instances/:id/nginx/servers', { schema: { params } }, plug('nginx', (api) => Nginx.listHttpServers(api).then((servers) => ({ servers }))));
  router.get('/instances/:id/nginx/locations', { schema: { params } }, plug('nginx', (api) => Nginx.listLocations(api).then((locations) => ({ locations }))));
  router.get('/instances/:id/nginx/upstreams', { schema: { params } }, plug('nginx', async (api) => ({ upstreams: await Nginx.listUpstreams(api), servers: await Nginx.listUpstreamServers(api) })));
  for (const [seg, kind] of [['servers', 'httpserver'], ['locations', 'location'], ['upstreams', 'upstream'], ['upstream-servers', 'upstreamserver']]) {
    router.post(`/instances/:id/nginx/${seg}/:uuid/toggle`, { schema: { params: uuidP, body: enabledBody }, ...act },
      plugAct('nginx', `nginx.${seg}.toggle`, (api, req) => Nginx.toggle(api, kind, req.params.uuid, req.body.enabled), (req) => req.params.uuid));
  }
  router.post('/instances/:id/nginx/apply', { schema: { params }, ...act }, plugAct('nginx', 'nginx.apply', async (api, _req, inst) => { const r = await Nginx.applyNginx(api); cfgPending.delete(`${inst.id}:nginx`); return r; }));


  // ── CRUD complet des plugins (créer / lire / modifier / cloner / supprimer) ────────────────────
  // Corps validés strictement par `crud.js` (clés inconnues refusées) ; l'audit ne contient que l'uuid ou le nom — jamais de valeur saisie.
  const mark = (inst, plugin) => { if (plugin !== 'acme') cfgPending.add(`${inst.id}:${plugin}`); };
  const crudBody = { type: 'object', maxProperties: 60 };
  const CRUD = {
    acme: { certificates: Acme.ENT.certificates, accounts: Acme.ENT.accounts, validations: Acme.ENT.validations, automations: Acme.ENT.actions },
    haproxy: { servers: Haproxy.ENT.servers, healthchecks: Haproxy.ENT.healthchecks, backends: Haproxy.ENT.backends, acls: Haproxy.ENT.acls, rules: Haproxy.ENT.actions, frontends: Haproxy.ENT.frontends },
    nginx: { servers: Nginx.ENT.httpServers, locations: Nginx.ENT.locations, upstreams: Nginx.ENT.upstreams, 'upstream-servers': Nginx.ENT.upstreamServers },
  };
  const LISTS = { // listes déjà exposées plus haut (normalisées) : on ne les redéclare pas
    acme: ['certificates', 'accounts', 'automations'], haproxy: ['servers', 'backends', 'frontends'], nginx: ['servers', 'locations', 'upstreams'],
  };
  const LIST_EXTRA = {
    'acme/validations': (api) => Acme.listValidations(api).then((validations) => ({ validations })),
    'haproxy/healthchecks': (api) => Haproxy.ENT.healthchecks.list(api).then((healthchecks) => ({ healthchecks })),
    'haproxy/acls': (api) => Haproxy.ENT.acls.list(api).then((acls) => ({ acls })),
    'haproxy/rules': (api) => Haproxy.ENT.actions.list(api).then((rules) => ({ rules })),
    'nginx/upstream-servers': (api) => Nginx.listUpstreamServers(api).then((servers) => ({ servers })),
  };
  for (const [plugin, ents] of Object.entries(CRUD)) {
    for (const [seg, ent] of Object.entries(ents)) {
      const at = `/instances/:id/${plugin}/${seg}`;
      const tag = `${plugin}.${seg}`;
      const extra = LIST_EXTRA[`${plugin}/${seg}`];
      if (extra) router.get(at, { schema: { params } }, plug(plugin, extra));
      else if (!LISTS[plugin].includes(seg)) throw new Error(`liste manquante pour ${tag}`);
      router.get(`${at}/:uuid`, { schema: { params: uuidP } }, plug(plugin, (api, req) => ent.get(api, req.params.uuid)));
      router.post(at, { schema: { params, body: crudBody }, ...act },
        plugAct(plugin, `${tag}.create`, async (api, req, inst) => { const r = await ent.create(api, req.body, { verify: true }); mark(inst, plugin); return r; }, () => 'new'));
      router.put(`${at}/:uuid`, { schema: { params: uuidP, body: crudBody }, ...act },
        plugAct(plugin, `${tag}.update`, async (api, req, inst) => { const r = await ent.update(api, req.params.uuid, req.body, { verify: true }); mark(inst, plugin); return r; }, (req) => req.params.uuid));
      router.post(`${at}/:uuid/clone`, { schema: { params: uuidP }, ...act },
        plugAct(plugin, `${tag}.clone`, async (api, req, inst) => { const r = await ent.clone(api, req.params.uuid); mark(inst, plugin); return r; }, (req) => req.params.uuid));
      router.delete(`${at}/:uuid`, { schema: { params: uuidP }, ...act },
        plugAct(plugin, `${tag}.delete`, async (api, req, inst) => { const r = await ent.remove(api, req.params.uuid); mark(inst, plugin); return r; }, (req) => req.params.uuid));
    }
  }
  router.get('/instances/:id/acme/lookups', { schema: { params } }, plug('acme', (api) => Acme.getLookups(api)));
  router.get('/instances/:id/haproxy/lookups', { schema: { params } }, plug('haproxy', (api) => Haproxy.getLookups(api)));
  router.get('/instances/:id/nginx/lookups', { schema: { params } }, plug('nginx', (api) => Nginx.getLookups(api)));
  for (const plugin of ['haproxy', 'nginx']) {
    router.get(`/instances/:id/${plugin}/state`, { schema: { params } }, plug(plugin, (_api, _req, inst) => ({ pending: cfgPending.has(`${inst.id}:${plugin}`) })));
  }
  // Appliquer : seul chemin d'application (haproxy : configtest bloquant ; nginx : reconfigure + statut du démon).
  router.post('/instances/:id/nginx/configtest', { schema: { params }, ...act }, plug('nginx', (api) => Nginx.configtest(api)));
  router.post('/instances/:id/acme/accounts/:uuid/register', { schema: { params: uuidP }, ...act },
    plugAct('acme', 'acme.account.register', (api, req) => Acme.registerAccount(api, req.params.uuid), (req) => req.params.uuid));
  router.post('/instances/:id/acme/certificates/issue', { schema: { params, body: crudBody }, ...act },
    plugAct('acme', 'acme.certificates.issue', (api, req) => Acme.createCertificate(api, req.body), () => 'new'));
  router.post('/instances/:id/haproxy/publish', { schema: { params, body: { type: 'object', maxProperties: 12 } }, ...act },
    plugAct('haproxy', 'haproxy.publish', async (api, req, inst) => { const r = await Haproxy.publishService(api, req.body); cfgPending.delete(`${inst.id}:haproxy`); return r; }, (req) => String(req.body?.domain ?? '').slice(0, 100)));
  router.post('/instances/:id/nginx/publish', { schema: { params, body: { type: 'object', maxProperties: 12 } }, ...act },
    plugAct('nginx', 'nginx.publish', async (api, req, inst) => { const r = await Nginx.upsertServer(api, req.body); cfgPending.delete(`${inst.id}:nginx`); return r; }, (req) => String(req.body?.domain ?? '').slice(0, 100)));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['host'], additionalProperties: false, properties: { instanceId: str(64), host: str(253), port: { type: 'integer', minimum: 1, maximum: 65535 }, apiKey: str(512), apiSecret: str(512), ignoreSslErrors: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    const blank = (v) => !v || v === MASK;
    if ((blank(cfg.apiKey) || blank(cfg.apiSecret)) && cfg.instanceId) { // secrets masqués : on réutilise ceux de l'instance stockée
      const stored = await getInstance(cfg.instanceId);
      // Les secrets stockés ne sont réutilisés que si la cible (hôte, port) n'a pas changé.
      if (cfg.host !== stored.config.host || Number(cfg.port ?? 443) !== Number(stored.config.port ?? 443)) return { ok: false, error: 'invalid_input' };
      if (blank(cfg.apiKey)) cfg.apiKey = stored.config.apiKey;
      if (blank(cfg.apiSecret)) cfg.apiSecret = stored.config.apiSecret;
    }
    try {
      const api = createClient(cfg, ctx, { timeoutMs: 8000 });
      const f = await api.get('core/firmware/status');
      const capabilities = await detectInstalledPlugins(api).catch(() => null); // information accessoire : n'invalide pas le test
      return { ok: true, version: f.product?.product_version ?? f.product_version ?? null, ...(capabilities ? { capabilities } : {}) };
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
