// Détection des transitions d'alerte (fonction pure sur l'état mémoire) : un événement par TRANSITION, jamais par collecte.
export const CRASH_WINDOW_MS = 10 * 60_000;
export const CRASH_RESTARTS = 3;
export const OFFLINE_AFTER = 2; // échecs consécutifs avant `host-offline` (évite le battement sur un échec isolé)

/** Échec de collecte → événements éventuels. */
export function onFailure(st, code) {
  st.failures++;
  const out = [];
  if (st.failures >= OFFLINE_AFTER && st.prevStatus !== 'down') out.push({ type: 'docker-manager.host-offline', severity: 'warning', payload: { reason: code } });
  if (st.failures >= OFFLINE_AFTER) st.prevStatus = 'down';
  return out;
}

/** Collecte réussie → événements (hôte rétabli, unhealthy, crash-loop et leurs retours à la normale). */
export function onSuccess(st, snapshot, now = Date.now()) {
  const out = [];
  if (st.prevStatus === 'down') out.push({ type: 'docker-manager.host-recovered', severity: 'info', payload: {} });
  st.failures = 0; st.prevStatus = snapshot.status;

  const brief = (c, extra = {}) => ({ containerId: c.shortId, name: c.name, stack: c.stack || null, ...extra });
  const unhealthyNow = new Set();
  const crashNow = new Set();
  const seen = new Set();
  for (const c of snapshot.containers) {
    seen.add(c.id);
    if (c.health === 'unhealthy') {
      unhealthyNow.add(c.id);
      if (!st.unhealthy.has(c.id)) out.push({ type: 'docker-manager.container-unhealthy', severity: 'warning', payload: brief(c, { restartCount: c.restartCount }) });
    } else if (st.unhealthy.has(c.id)) out.push({ type: 'docker-manager.container-recovered', severity: 'info', payload: brief(c, { reason: 'healthy' }) });

    // Boucle de redémarrages : RestartCount +N sur la fenêtre, ou état « restarting » sur 3 collectes consécutives.
    const hist = (st.restartHist.get(c.id) ?? []).filter((h) => now - h.t <= CRASH_WINDOW_MS);
    hist.push({ t: now, n: c.restartCount }); st.restartHist.set(c.id, hist);
    const delta = c.restartCount - Math.min(...hist.map((h) => h.n));
    const rs = c.state === 'restarting' ? (st.restartingPolls.get(c.id) ?? 0) + 1 : 0;
    st.restartingPolls.set(c.id, rs);
    if (delta >= CRASH_RESTARTS || rs >= 3) {
      crashNow.add(c.id);
      if (!st.crashLoop.has(c.id)) out.push({ type: 'docker-manager.container-crash-loop', severity: 'warning', payload: brief(c, { restarts: delta, windowMin: CRASH_WINDOW_MS / 60_000, state: c.state }) });
    } else if (st.crashLoop.has(c.id)) out.push({ type: 'docker-manager.container-recovered', severity: 'info', payload: brief(c, { reason: 'stable' }) });
  }
  for (const id of [...st.restartHist.keys()]) if (!seen.has(id)) { st.restartHist.delete(id); st.restartingPolls.delete(id); }
  st.unhealthy = unhealthyNow; st.crashLoop = crashNow;
  out.push(...swarmTransitions(st, snapshot.swarm));
  return out;
}

/** Swarm (manager seulement) : un événement par TRANSITION de l'ensemble des nœuds hors ligne / services dégradés. */
export function swarmTransitions(st, sw) {
  const out = [];
  const nodesNow = new Set(sw?.isManager ? sw.downNodes : []);
  const svcNow = new Set(sw?.isManager ? sw.degradedServices : []);
  const prevNodes = st.swarmDownNodes ?? new Set(); const prevSvc = st.swarmDegraded ?? new Set();
  for (const n of nodesNow) if (!prevNodes.has(n)) out.push({ type: 'docker-manager.swarm-node-down', severity: 'warning', payload: { node: n } });
  for (const n of prevNodes) if (!nodesNow.has(n)) out.push({ type: 'docker-manager.swarm-node-recovered', severity: 'info', payload: { node: n } });
  for (const n of svcNow) if (!prevSvc.has(n)) out.push({ type: 'docker-manager.swarm-service-degraded', severity: 'warning', payload: { service: n } });
  for (const n of prevSvc) if (!svcNow.has(n)) out.push({ type: 'docker-manager.swarm-service-recovered', severity: 'info', payload: { service: n } });
  st.swarmDownNodes = nodesNow; st.swarmDegraded = svcNow;
  return out;
}
