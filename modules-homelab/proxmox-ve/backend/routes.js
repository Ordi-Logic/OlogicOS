import { createClient, ProxError, TOKEN_ID } from './client.js';
import { collect } from './collect.js';
import { stateOf, loadLatest, loadHistory, audit, noteAction } from './state.js';
import * as A from './actions.js';
import * as C from './collectors.js';
import * as U from './updates.js';
import * as G from './upgrade.js';
import { checkNode } from './validate.js';

const MASK = '********';
const str = (max = 255) => ({ type: 'string', maxLength: max });
const idParam = { id: str(64) };
const mk = (extra = {}) => ({ type: 'object', required: ['id', ...Object.keys(extra)], properties: { ...idParam, ...Object.fromEntries(Object.keys(extra).map((k) => [k, str(300)])) } });
const params = mk();
const guestParams = mk({ node: 1, type: 1, vmid: 1 });

// Traduit une erreur en réponse HTTP : code seulement, jamais le message brut ni de secret.
function toHttp(e) {
  const bad = ['invalid_input', 'invalid_target', 'invalid_token', 'invalid_request'];
  const conflict = ['update_in_progress', 'SSH_NOT_CONFIGURED'];
  const statusCode = bad.includes(e.code) ? 400 : conflict.includes(e.code) ? 409 : e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : 502;
  return Object.assign(new Error(e.code ?? 'error'), { statusCode });
}

export async function createRoutes(ctx) {
  const { router, getInstance } = ctx;
  const act = { preHandler: router.requireRole('admin', 'operator') };
  const userOf = (req) => req.currentUser && String(req.currentUser._id ?? req.currentUser.id);
  const run = (fn) => async (req) => {
    const inst = await getInstance(req.params.id); // 404 si l'instance n'appartient pas au module
    try { return await fn(createClient(inst.config, ctx), req, inst); } catch (e) { if (e instanceof ProxError) throw toHttp(e); throw e; }
  };
  const doAction = (name, fn, target = () => '', vmidOf) => run(async (api, req, inst) => {
    if (vmidOf) noteAction(inst.id, vmidOf(req));
    try {
      const r = await fn(api, req, inst);
      await audit(ctx, inst, name, target(req), 'ok', userOf(req));
      return r;
    } catch (e) {
      await audit(ctx, inst, name, target(req), e.code ?? 'error', userOf(req));
      throw e;
    }
  });
  const g = (req) => [req.params.node, req.params.type, req.params.vmid];
  const tgt = (req) => `${req.params.type}/${req.params.vmid}`;
  const vm = (req) => req.params.vmid;
  const base = '/instances/:id/nodes/:node/:type/:vmid';

  // ── Instantané & historique (mémoire/Mongo, aucun appel Proxmox) ────────────────────────────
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

  // ── Lectures live ───────────────────────────────────────────────────────────────────────────
  router.get(`${base}/snapshots`, { schema: { params: guestParams } }, run((api, req) => A.listSnapshots(api, ...g(req)).then((snapshots) => ({ snapshots }))));
  router.get(`${base}/config`, { schema: { params: guestParams } }, run((api, req) => A.getConfig(api, ...g(req))));
  router.get('/instances/:id/nodes/:node/backup-storages', { schema: { params: mk({ node: 1 }) } }, run((api, req) => A.backupStorages(api, req.params.node).then((storages) => ({ storages }))));
  router.get('/instances/:id/tasks/:node/:upid', { schema: { params: mk({ node: 1, upid: 1 }) } }, run((api, req) => A.taskInfo(api, req.params.node, req.params.upid)));

  // ── Actions (admin/operator ; audit + événement persisté) ───────────────────────────────────
  router.post(`${base}/status/:action`, { schema: { params: mk({ node: 1, type: 1, vmid: 1, action: 1 }) }, ...act },
    doAction('power', (api, req) => A.power(api, ...g(req), req.params.action), (req) => `${tgt(req)}:${req.params.action}`, vm));
  router.post(`${base}/snapshots`, { schema: { params: guestParams, body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: str(40), description: str(255) } } }, ...act },
    doAction('snapshot.create', (api, req) => A.createSnapshot(api, ...g(req), req.body.name, req.body.description), (req) => `${tgt(req)}:${req.body.name}`));
  router.post(`${base}/snapshots/:name/rollback`, { schema: { params: mk({ node: 1, type: 1, vmid: 1, name: 1 }) }, ...act },
    doAction('snapshot.rollback', (api, req) => A.rollbackSnapshot(api, ...g(req), req.params.name), (req) => `${tgt(req)}:${req.params.name}`, vm));
  router.delete(`${base}/snapshots/:name`, { schema: { params: mk({ node: 1, type: 1, vmid: 1, name: 1 }) }, ...act },
    doAction('snapshot.delete', (api, req) => A.deleteSnapshot(api, ...g(req), req.params.name), (req) => `${tgt(req)}:${req.params.name}`));
  router.put(`${base}/config`, { schema: { params: guestParams, body: { type: 'object', additionalProperties: false, properties: { cores: { type: 'integer' }, memory: { type: 'integer' }, swap: { type: 'integer' }, onboot: { type: 'boolean' }, tags: { type: 'array', maxItems: 20, items: str(32) }, description: str(2048) } } }, ...act },
    doAction('config.update', (api, req) => A.setConfig(api, ...g(req), req.body), (req) => `${tgt(req)}:${Object.keys(req.body).join(',')}`));
  router.post(`${base}/backup`, { schema: { params: guestParams, body: { type: 'object', required: ['storage'], additionalProperties: false, properties: { storage: str(64), mode: str(16), compress: str(8) } } }, ...act },
    doAction('backup', (api, req) => A.backup(api, req.params.node, req.params.vmid, req.body), (req) => `${tgt(req)}→${req.body.storage}`));

  // ── Mises à jour des nœuds (liste et changelog : API ; installation : SSH) ──────────────────
  const nodeParams = mk({ node: 1 });
  const node = (req) => req.params.node;
  const nodeBase = '/instances/:id/nodes/:node';
  router.get('/instances/:id/updates', { schema: { params } }, async (req) => {
    const inst = await getInstance(req.params.id);
    return { instanceId: inst.id, sshConfigured: G.sshConfigured(inst.config), nodes: await U.loadUpdates(ctx, inst.id) };
  });
  router.get(`${nodeBase}/updates/changelog`, { schema: { params: nodeParams, querystring: { type: 'object', required: ['name'], properties: { name: str(128) } } } },
    run((api, req) => U.changelog(api, node(req), req.query.name)));
  router.post(`${nodeBase}/updates/refresh`, { schema: { params: nodeParams }, ...act },
    doAction('updates.refresh', (api, req, inst) => U.refreshNode(api, ctx, inst, checkNode(node(req))), node));
  router.post(`${nodeBase}/updates/install`, { schema: { params: nodeParams }, ...act },
    doAction('updates.install', (api, req, inst) => G.startInstall(ctx, inst, node(req)), node));
  router.get(`${nodeBase}/updates/install`, { schema: { params: nodeParams }, ...act },
    run((api, req, inst) => G.installStatus(ctx, inst, node(req))));
  router.delete(`${nodeBase}/ssh-host-key`, { schema: { params: nodeParams }, preHandler: router.requireRole('admin') },
    doAction('ssh.forget-host-key', (api, req, inst) => G.forgetHostKey(ctx, inst, node(req)), node));

  // ── Test de connexion (formulaire non enregistré) ───────────────────────────────────────────
  // admin uniquement : fait contacter un hôte arbitraire au serveur avec des identifiants saisis.
  router.post('/test-connection', {
    preHandler: router.requireRole('admin'),
    schema: { body: { type: 'object', required: ['host'], additionalProperties: false, properties: { instanceId: str(64), host: str(253), port: { type: 'integer', minimum: 1, maximum: 65535 }, apiTokenId: str(130), apiTokenSecret: str(256), ignoreSslErrors: { type: 'boolean' } } } },
  }, async (req) => {
    const cfg = { ...req.body };
    const blank = (v) => !v || v === MASK;
    if ((blank(cfg.apiTokenId) || blank(cfg.apiTokenSecret)) && cfg.instanceId) { // champs masqués/vides : on réutilise ceux de l'instance stockée
      const stored = await getInstance(cfg.instanceId);
      // Les secrets stockés ne sont réutilisés que si la cible (hôte, port) n'a pas changé.
      if (cfg.host !== stored.config.host || Number(cfg.port ?? 8006) !== Number(stored.config.port ?? 8006)) return { ok: false, error: 'invalid_input' };
      if (blank(cfg.apiTokenId)) cfg.apiTokenId = stored.config.apiTokenId;
      if (blank(cfg.apiTokenSecret)) cfg.apiTokenSecret = stored.config.apiTokenSecret;
    }
    if (cfg.apiTokenId && !TOKEN_ID.test(cfg.apiTokenId)) return { ok: false, error: 'invalid_token' };
    try {
      const api = createClient(cfg, ctx, { timeoutMs: 8000 });
      const version = await api.get('version');
      const { nodes, guests } = C.normResources(await api.get('cluster/resources'));
      if (!nodes.length) return { ok: false, error: 'NO_RESOURCES' };
      return { ok: true, version: version?.version ? String(version.version) : null, nodes: nodes.length, guests: guests.filter((x) => !x.template).length };
    } catch (e) { return { ok: false, error: e.code ?? 'error' }; }
  });
}
