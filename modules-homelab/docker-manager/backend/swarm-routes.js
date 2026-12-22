// Routes Swarm (/api/modules/docker-manager/:instanceId/swarm/...). Lecture d'inventaire : tout rôle ; logs, détails, secrets/configs
// et toutes les mutations : admin/operator + ctx.getInstance (404 si instance étrangère). Mutations auditées ; aucun jeton/secret en réponse.
import * as SW from './swarm.js';
import * as SV from './swarm-services.js';
import * as SR from './swarm-resources.js';
import * as SS from './swarm-stacks.js';
import { formSwarm } from './swarm-cluster.js';
import { clampTail } from './validate.js';

const str = (max = 255) => ({ type: 'string', maxLength: max });
const arr = (max, items = {}) => ({ type: 'array', maxItems: max, items });
const obj = (props, required = []) => ({ type: 'object', additionalProperties: false, required, properties: props });
const bool = { type: 'boolean' };
const kv = { type: 'object', additionalProperties: str(1024) };

export function createSwarmRoutes(ctx, { act, params, inst, wrap, doAction, userOf }) {
  const { router, getInstance } = ctx;
  const base = '/:instanceId/swarm';
  const P = params();
  const get = (path, opts, fn) => router.get(`${base}${path}`, opts, async (req) => wrap(async () => fn(await inst(req), req)));
  const read = { schema: { params: P } };
  const sens = { ...act, schema: { params: P } };
  const post = (path, schema, name, target, fn) => router.post(`${base}${path}`, { ...act, schema }, doAction(name, target, fn));
  const idp = (extra = {}) => params({ id: str(128), ...extra });

  // ── Lecture ────────────────────────────────────────────────────────────────────────────
  get('', read, (i) => SW.status(ctx, i));
  get('/nodes', read, async (i) => ({ nodes: await SW.listNodes(ctx, i) }));
  get('/services', read, async (i) => ({ services: await SV.listServices(ctx, i) }));
  get('/stacks', read, async (i) => ({ stacks: await SS.listStacks(ctx, i) }));
  get('/networks', read, async (i) => ({ networks: await SR.listOverlayNetworks(ctx, i) }));
  get('/services/:id', { ...act, schema: { params: idp() } }, (i, r) => SV.inspectService(ctx, i, r.params.id));
  get('/services/:id/tasks', { ...act, schema: { params: idp() } }, async (i, r) => ({ tasks: await SV.tasks(ctx, i, r.params.id) }));
  get('/services/:id/logs', { ...act, schema: { params: idp(), querystring: { type: 'object', additionalProperties: false, properties: { tail: { type: 'integer', minimum: 1, maximum: 5000 } } } } },
    (i, r) => SV.logs(ctx, i, r.params.id, { tail: clampTail(r.query.tail, 200, 5000) }));
  get('/secrets', sens, async (i) => ({ secrets: await SR.listSecrets(ctx, i) }));
  get('/configs', sens, async (i) => ({ configs: await SR.listConfigs(ctx, i) }));

  // ── Cluster ────────────────────────────────────────────────────────────────────────────
  post('/init', { params: P, body: obj({ advertiseAddr: str(260), listenAddr: str(260), dataPathAddr: str(260), autolock: bool, forceNewCluster: bool }) }, 'swarm.init', () => 'cluster', (i, r) => SW.init(ctx, i, r.body ?? {}));
  post('/leave', { params: P, body: obj({ confirm: str(128), force: bool }, ['confirm']) }, 'swarm.leave', () => 'node', (i, r) => SW.leave(ctx, i, r.body));
  post('/tokens/rotate', { params: P, body: obj({ worker: bool, manager: bool }) }, 'swarm.rotate-tokens', (r) => [r.body?.worker && 'worker', r.body?.manager && 'manager'].filter(Boolean).join(','), (i, r) => SW.rotateTokens(ctx, i, r.body ?? {}));
  post('/autolock', { params: P, body: obj({ enabled: bool }, ['enabled']) }, 'swarm.autolock', (r) => String(r.body.enabled), (i, r) => SW.setAutolock(ctx, i, r.body.enabled));

  // Assistant : init sur cette instance (si besoin) puis join des instances listées (résolues via getInstance : 404 si étrangères).
  post('/form', {
    params: P, body: obj({ advertiseAddr: str(260), autolock: bool, joins: arr(20, obj({ instanceId: str(64), role: { enum: ['worker', 'manager'] }, advertiseAddr: str(260) }, ['instanceId'])) }),
  }, 'swarm.form', (r) => `${(r.body.joins ?? []).length} join`, async (i, r) => {
    const joins = [];
    for (const j of r.body.joins ?? []) joins.push({ inst: await getInstance(j.instanceId), role: j.role, advertiseAddr: j.advertiseAddr });
    return formSwarm(ctx, i, joins, { advertiseAddr: r.body.advertiseAddr, autolock: r.body.autolock, userId: userOf(r) });
  });

  // ── Nœuds ──────────────────────────────────────────────────────────────────────────────
  const nodeP = params({ nodeId: str(128) });
  post('/nodes/:nodeId/update', { params: nodeP, body: obj({ role: { enum: ['worker', 'manager'] }, availability: { enum: ['active', 'pause', 'drain'] }, labels: kv }) },
    'swarm.node-update', (r) => r.params.nodeId.slice(0, 64), (i, r) => SW.updateNode(ctx, i, r.params.nodeId, r.body ?? {}));
  post('/nodes/:nodeId/remove', { params: nodeP, body: obj({ confirm: str(128), force: bool }, ['confirm']) },
    'swarm.node-remove', (r) => r.params.nodeId.slice(0, 64), (i, r) => SW.removeNode(ctx, i, r.params.nodeId, r.body));

  // ── Services ───────────────────────────────────────────────────────────────────────────
  const svcBody = obj({
    name: str(63), image: str(256), mode: { enum: ['replicated', 'global'] }, replicas: { type: 'integer', minimum: 0, maximum: 1000 },
    ports: arr(20, obj({ published: { type: ['integer', 'string'] }, target: { type: ['integer', 'string'] }, protocol: { enum: ['tcp', 'udp', 'sctp'] }, mode: { enum: ['ingress', 'host'] } }, ['target'])),
    env: arr(200, obj({ key: str(128), value: str(16384) }, ['key'])), networks: arr(20, str(63)), constraints: arr(20, str(300)), labels: kv,
    mounts: arr(50, obj({ source: str(1024), target: str(1024), readOnly: bool }, ['source', 'target'])), secrets: arr(20, obj({ name: str(63), target: str(128) }, ['name'])),
    memoryLimitMb: { type: 'number' }, cpuLimit: { type: 'number' },
  }, ['name', 'image']);
  post('/services', { params: P, body: svcBody }, 'swarm.service-create', (r) => r.body.name.slice(0, 64), (i, r) => SV.createService(ctx, i, r.body));
  const sp = idp(); const tgt = (r) => r.params.id.slice(0, 64);
  post('/services/:id/scale', { params: sp, body: obj({ replicas: { type: 'integer', minimum: 0, maximum: 1000 } }, ['replicas']) }, 'swarm.service-scale', tgt, (i, r) => SV.scale(ctx, i, r.params.id, r.body.replicas));
  post('/services/:id/image', { params: sp, body: obj({ image: str(256) }, ['image']) }, 'swarm.service-image', tgt, (i, r) => SV.updateImage(ctx, i, r.params.id, r.body.image));
  post('/services/:id/restart', { params: sp }, 'swarm.service-restart', tgt, (i, r) => SV.restart(ctx, i, r.params.id));
  post('/services/:id/rollback', { params: sp }, 'swarm.service-rollback', tgt, (i, r) => SV.rollback(ctx, i, r.params.id));
  post('/services/:id/remove', { params: sp, body: obj({ confirm: str(128) }, ['confirm']) }, 'swarm.service-remove', tgt, (i, r) => SV.removeService(ctx, i, r.params.id, r.body));

  // ── Stacks Compose ─────────────────────────────────────────────────────────────────────
  const stackBody = obj({ stackName: str(63), composeYaml: str(262144), envVars: arr(200, obj({ key: str(128), value: str(16384), isSecret: bool }, ['key'])) }, ['stackName']);
  router.post(`${base}/stacks/validate`, { ...act, schema: { params: P, body: stackBody } }, async (req) => wrap(async () => SS.validate(await inst(req), req.body)));
  post('/stacks/deploy', { params: P, body: stackBody }, 'swarm.stack-deploy', (r) => r.body.stackName.slice(0, 64), (i, r) => SS.deploy(ctx, i, r.body, { userId: userOf(r) }));
  post('/stacks/:name/remove', { params: params({ name: str(63) }), body: obj({ confirm: str(63) }, ['confirm']) }, 'swarm.stack-remove', (r) => r.params.name.slice(0, 64), (i, r) => SS.removeStack(ctx, i, r.params.name, r.body));

  // ── Secrets, configs, réseaux overlay ──────────────────────────────────────────────────
  const named = obj({ name: str(63), value: str(512 * 1024), labels: kv }, ['name', 'value']);
  post('/secrets', { params: P, body: named }, 'swarm.secret-create', (r) => r.body.name.slice(0, 64), (i, r) => SR.createSecret(ctx, i, r.body));
  post('/secrets/:id/remove', { params: idp(), body: obj({ confirm: str(63) }, ['confirm']) }, 'swarm.secret-remove', tgt, (i, r) => SR.removeSecret(ctx, i, r.params.id, r.body));
  post('/configs', { params: P, body: named }, 'swarm.config-create', (r) => r.body.name.slice(0, 64), (i, r) => SR.createConfig(ctx, i, r.body));
  post('/configs/:id/remove', { params: idp(), body: obj({ confirm: str(63) }, ['confirm']) }, 'swarm.config-remove', tgt, (i, r) => SR.removeConfig(ctx, i, r.params.id, r.body));
  post('/networks', { params: P, body: obj({ name: str(63), attachable: bool, internal: bool, encrypted: bool, labels: kv }, ['name']) }, 'swarm.network-create', (r) => r.body.name.slice(0, 64), (i, r) => SR.createOverlayNetwork(ctx, i, r.body));
  post('/networks/:id/remove', { params: idp(), body: obj({ confirm: str(63) }, ['confirm']) }, 'swarm.network-remove', tgt, (i, r) => SR.removeOverlayNetwork(ctx, i, r.params.id, r.body));
}
