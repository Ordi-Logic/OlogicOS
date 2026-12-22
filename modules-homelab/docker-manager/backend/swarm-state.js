// Résumé de l'état Swarm d'un nœud (fonction pure sur la réponse `info` du démon), sans secret.
/** Résumé local (info du démon) : forme stable, sans secret. */
export function summarize(info = {}) {
  const s = info.Swarm ?? {};
  const state = s.LocalNodeState ?? 'inactive';
  return {
    state, active: state === 'active' || state === 'pending',
    isManager: s.ControlAvailable === true, nodeId: s.NodeID || null, nodeAddr: s.NodeAddr || null,
    clusterId: s.Cluster?.ID ?? null, nodes: s.Nodes ?? null, managers: s.Managers ?? null,
    remoteManagers: (s.RemoteManagers ?? []).map((m) => ({ nodeId: m.NodeID, addr: m.Addr })),
    error: s.Error || null, autolock: s.Cluster?.Spec?.EncryptionConfig?.AutoLockManagers === true,
  };
}

/** Instantané Swarm pour la collecte (manager seulement) : nœuds hors ligne et services dégradés. */
export function swarmBrief(sw, nodes = [], services = []) {
  const downNodes = nodes.filter((n) => n.Status?.State !== 'ready' || n.ManagerStatus?.Reachability === 'unreachable').map((n) => n.Description?.Hostname ?? n.ID.slice(0, 12));
  const degraded = services.filter((x) => x.ServiceStatus && x.ServiceStatus.RunningTasks < x.ServiceStatus.DesiredTasks).map((x) => x.Spec?.Name);
  return { ...sw, nodeCount: nodes.length, nodesDown: downNodes.length, downNodes: downNodes.slice(0, 20), serviceCount: services.length, servicesDegraded: degraded.length, degradedServices: degraded.slice(0, 20) };
}
