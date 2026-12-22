// Swarm : état du nœud, init / leave, rotation des jetons, gestion des nœuds. Tout passe par ctx.connectors.docker
// (via clientOf). Les jetons de join (worker/manager) ne quittent JAMAIS le serveur : ni réponse HTTP/MCP, ni log, ni audit.
import { DmError } from './validate.js';
import { summarize } from './swarm-state.js';
import { clientOf, refresh } from './actions.js';
import { addr, enumOf, labels, ref, NODE_AVAILABILITY, NODE_ROLES, SWARM_PORT } from './swarm-validate.js';

export { summarize };

export async function status(ctx, inst) {
  return summarize(await clientOf(ctx, inst.config).info());
}

/** Exige un nœud manager (sinon NOT_SWARM_MANAGER / NOT_IN_SWARM). Retourne { docker, sw }. */
export async function manager(ctx, inst) {
  const docker = clientOf(ctx, inst.config);
  const sw = summarize(await docker.info());
  if (!sw.active) throw new DmError('NOT_IN_SWARM');
  if (!sw.isManager) throw new DmError('NOT_SWARM_MANAGER');
  return { docker, sw };
}

export async function init(ctx, inst, { advertiseAddr, listenAddr, dataPathAddr, autolock = false, forceNewCluster = false } = {}) {
  const docker = clientOf(ctx, inst.config);
  if (summarize(await docker.info()).active) throw new DmError('ALREADY_IN_SWARM');
  const adv = addr(advertiseAddr ?? inst.config?.host, { defaultPort: SWARM_PORT });
  const listen = addr(listenAddr ?? `0.0.0.0:${SWARM_PORT}`, { defaultPort: SWARM_PORT });
  const spec = { ListenAddr: listen.text, AdvertiseAddr: adv.text, ForceNewCluster: forceNewCluster === true, Spec: { EncryptionConfig: { AutoLockManagers: autolock === true } } };
  if (dataPathAddr) spec.DataPathAddr = addr(dataPathAddr).host;
  const nodeId = await docker.swarmInit(spec);
  await refresh(ctx, inst);
  return { ok: true, nodeId: typeof nodeId === 'string' ? nodeId : null, advertiseAddr: adv.text };
}

/** Quitte le swarm. `confirm` = nom de l'instance. Un manager doit être quitté avec `force` (Docker l'exige). */
export async function leave(ctx, inst, { confirm, force = false } = {}) {
  if (confirm !== inst.name) throw new DmError('confirmation_required');
  const docker = clientOf(ctx, inst.config);
  const sw = summarize(await docker.info());
  if (!sw.active) throw new DmError('NOT_IN_SWARM');
  if (sw.isManager && sw.managers <= 1 && sw.nodes > 1 && force !== true) throw new DmError('last_manager');
  await docker.swarmLeave({ force: force === true });
  await refresh(ctx, inst);
  return { ok: true };
}

export async function rotateTokens(ctx, inst, { worker = false, manager: mgr = false } = {}) {
  if (!worker && !mgr) throw new DmError('invalid_input');
  const { docker } = await manager(ctx, inst);
  const cur = await docker.swarmInspect();
  await docker.swarmUpdate({ version: cur.Version?.Index, spec: cur.Spec, rotateWorkerToken: worker === true, rotateManagerToken: mgr === true });
  return { ok: true, rotated: [worker ? 'worker' : null, mgr ? 'manager' : null].filter(Boolean) };
}

export async function setAutolock(ctx, inst, enabled) {
  const { docker } = await manager(ctx, inst);
  const cur = await docker.swarmInspect();
  const spec = { ...cur.Spec, EncryptionConfig: { AutoLockManagers: enabled === true } };
  await docker.swarmUpdate({ version: cur.Version?.Index, spec });
  return { ok: true, autolock: enabled === true };
}

// ── Nœuds ────────────────────────────────────────────────────────────────────────────────
export const nodeBrief = (n) => ({
  id: n.ID, hostname: n.Description?.Hostname ?? null, role: n.Spec?.Role ?? null, availability: n.Spec?.Availability ?? null,
  state: n.Status?.State ?? null, addr: n.Status?.Addr ?? null, leader: n.ManagerStatus?.Leader === true, reachability: n.ManagerStatus?.Reachability ?? null,
  labels: n.Spec?.Labels ?? {}, engineVersion: n.Description?.Engine?.EngineVersion ?? null, os: n.Description?.Platform?.OS ?? null, arch: n.Description?.Platform?.Architecture ?? null,
  cpus: n.Description?.Resources?.NanoCPUs ? Math.round(n.Description.Resources.NanoCPUs / 1e8) / 10 : null, memBytes: n.Description?.Resources?.MemoryBytes ?? null,
});

export async function listNodes(ctx, inst) {
  const { docker } = await manager(ctx, inst);
  return (await docker.listNodes()).map(nodeBrief).sort((a, b) => (a.role === b.role ? String(a.hostname).localeCompare(String(b.hostname)) : a.role === 'manager' ? -1 : 1));
}

/** Modifie rôle / disponibilité / labels d'un nœud (spec complète + Version.Index, comme l'exige l'API). */
export async function updateNode(ctx, inst, nodeId, { role, availability, labels: lab } = {}) {
  ref(nodeId);
  const { docker } = await manager(ctx, inst);
  const nodes = await docker.listNodes();
  const cur = nodes.find((n) => n.ID === nodeId || n.ID.startsWith(nodeId));
  if (!cur) throw new DmError('NOT_FOUND');
  const spec = { ...cur.Spec };
  if (role !== undefined) {
    enumOf(role, NODE_ROLES);
    if (role === 'worker' && cur.Spec.Role === 'manager' && nodes.filter((n) => n.Spec?.Role === 'manager').length <= 1) throw new DmError('last_manager');
    spec.Role = role;
  }
  if (availability !== undefined) spec.Availability = enumOf(availability, NODE_AVAILABILITY);
  if (lab !== undefined) spec.Labels = labels(lab);
  await docker.updateNode(cur.ID, cur.Version.Index, spec);
  return { ok: true, id: cur.ID };
}

/** Supprime un nœud du swarm : doit être `down` (ou `force`). Le nom d'hôte doit être retapé. */
export async function removeNode(ctx, inst, nodeId, { confirm, force = false } = {}) {
  ref(nodeId);
  const { docker } = await manager(ctx, inst);
  const nodes = await docker.listNodes();
  const cur = nodes.find((n) => n.ID === nodeId || n.ID.startsWith(nodeId));
  if (!cur) throw new DmError('NOT_FOUND');
  if (confirm !== cur.Description?.Hostname) throw new DmError('confirmation_required');
  if (cur.Spec?.Role === 'manager' && nodes.filter((n) => n.Spec?.Role === 'manager').length <= 1) throw new DmError('last_manager');
  await docker.removeNode(cur.ID, { force: force === true });
  return { ok: true };
}
