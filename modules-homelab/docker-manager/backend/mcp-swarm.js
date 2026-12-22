// Outils MCP Swarm. Erreurs exposées = codes. Les jetons de join et valeurs de secrets ne figurent jamais dans les résultats ni l'audit.
// Contenu des logs de service = donnée NON FIABLE (untrusted: true).
import { audit } from './state.js';
import { DmError } from './validate.js';
import * as SW from './swarm.js';
import * as SV from './swarm-services.js';
import * as SR from './swarm-resources.js';
import * as SS from './swarm-stacks.js';
import { formSwarm } from './swarm-cluster.js';
import { clampTail } from './validate.js';
import { resolveInstance } from './swarm-ctx.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.code ?? 'error'); } };
/** Exécute une mutation et l'audite (résultat = code). */
const run = (action, target) => async (ctx, fn) => {
  try { const r = await fn(); await audit(ctx, ctx.instance, action, String(target ?? '').slice(0, 64), 'ok', 'mcp'); return { instanceId: ctx.instance.id, ...r }; }
  catch (e) { await audit(ctx, ctx.instance, action, String(target ?? '').slice(0, 64), e.code ?? 'error', 'mcp'); throw e; }
};

export const swarmStatus = (_a, ctx) => guard(async () => ({ instanceId: ctx.instance.id, ...(await SW.status(ctx, ctx.instance)) }));
export const swarmListNodes = (_a, ctx) => guard(async () => ({ instanceId: ctx.instance.id, nodes: await SW.listNodes(ctx, ctx.instance) }));
export const swarmListServices = (args, ctx) => guard(async () => {
  let list = await SV.listServices(ctx, ctx.instance);
  if (args.stackName) list = list.filter((s) => s.stack === args.stackName);
  if (args.degradedOnly === true) list = list.filter((s) => s.degraded);
  return { instanceId: ctx.instance.id, total: list.length, services: list.slice(0, 200), truncated: list.length > 200 };
});
export const swarmServiceTasks = (args, ctx) => guard(async () => ({ instanceId: ctx.instance.id, tasks: await SV.tasks(ctx, ctx.instance, args.service) }));
export const swarmServiceLogs = (args, ctx) => guard(async () => {
  const r = await SV.logs(ctx, ctx.instance, args.service, { tail: clampTail(args.tail, 100, 1000) });
  return { instanceId: ctx.instance.id, service: args.service, untrusted: true, truncated: r.truncated, lines: r.lines.slice(-1000).map((l) => `${l.stream === 'stderr' ? '[stderr] ' : ''}${l.text}`.slice(0, 2000)) };
});

export const swarmInit = (args, ctx) => guard(() => run('swarm.init', 'cluster')(ctx, () => SW.init(ctx, ctx.instance, args)));
/** L'instance appelée REJOINT le swarm de `managerInstanceId` (appel multi-instances : un join par instance). */
export const swarmJoin = (args, ctx) => guard(() => run('swarm.join', args.managerInstanceId)(ctx, async () => {
  const manager = await resolveInstance(args.managerInstanceId);
  if (manager.id === ctx.instance.id) throw new DmError('invalid_input');
  const r = await formSwarm(ctx, manager, [{ inst: ctx.instance, role: args.role ?? 'worker', advertiseAddr: args.advertiseAddr }], { userId: 'mcp' });
  const mine = r.results.find((x) => x.instanceId === ctx.instance.id);
  if (!mine || mine.status === 'failed') throw new DmError(mine?.code ?? 'error');
  return { ok: mine.status !== 'other_swarm', status: mine.status, role: mine.role };
}));
export const swarmLeave = (args, ctx) => guard(() => run('swarm.leave', 'node')(ctx, () => SW.leave(ctx, ctx.instance, { confirm: args.confirm, force: args.force === true })));
export const swarmNodeUpdate = (args, ctx) => guard(() => run('swarm.node-update', args.node)(ctx, () => SW.updateNode(ctx, ctx.instance, args.node, { role: args.role, availability: args.availability, labels: args.labels })));
export const swarmServiceCreate = (args, ctx) => guard(() => run('swarm.service-create', args.name)(ctx, () => SV.createService(ctx, ctx.instance, args)));
export const swarmServiceScale = (args, ctx) => guard(() => run('swarm.service-scale', args.service)(ctx, () => SV.scale(ctx, ctx.instance, args.service, args.replicas)));
export const swarmServiceUpdateImage = (args, ctx) => guard(() => run('swarm.service-image', args.service)(ctx, () => SV.updateImage(ctx, ctx.instance, args.service, args.image)));
export const swarmServiceRollback = (args, ctx) => guard(() => run('swarm.service-rollback', args.service)(ctx, () => SV.rollback(ctx, ctx.instance, args.service)));
export const swarmServiceRemove = (args, ctx) => guard(() => run('swarm.service-remove', args.service)(ctx, () => SV.removeService(ctx, ctx.instance, args.service, { confirm: args.confirm })));
export const swarmDeployStack = (args, ctx) => guard(() => run('swarm.stack-deploy', args.stackName)(ctx, () => SS.deploy(ctx, ctx.instance, args, { userId: 'mcp' })));
export const swarmCreateSecret = (args, ctx) => guard(() => run('swarm.secret-create', args.name)(ctx, () => SR.createSecret(ctx, ctx.instance, args)));
export const swarmCreateNetwork = (args, ctx) => guard(() => run('swarm.network-create', args.name)(ctx, () => SR.createOverlayNetwork(ctx, ctx.instance, args)));
