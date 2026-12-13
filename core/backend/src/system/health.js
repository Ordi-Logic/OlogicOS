/**
 * Vue de santé du scheduler + pools de connexions, partagée par `/api/system/scheduler-stats` et l'outil MCP
 * `core_get_scheduler_health`. Aucune IP, URL, identifiant ni secret : module, nom d'instance et compteurs seulement.
 */
export function createHealthProvider({ scheduler, connectors, service }) {
  return async function getHealth({ canAccess = () => true, includePool = true } = {}) {
    if (!scheduler) return { enabled: false };
    const stats = scheduler.getStats();
    const names = new Map((await service.list().catch(() => [])).map((i) => [String(i.id), i.name]));
    const label = (x) => ({ moduleId: x.moduleId, instanceId: x.instanceId, instance: names.get(String(x.instanceId)) ?? null });
    const keep = (x) => canAccess(x.moduleId);

    const jobs = stats.jobs.filter(keep).map((j) => ({ ...label(j), jobId: j.jobId, intervalMs: j.intervalMs, state: j.state, avgDurationMs: j.avgDurationMs, p95DurationMs: j.p95DurationMs, maxWaitMs: j.maxWaitMs, runs: j.runs, failures: j.failures, skipped: j.skipped, consecutiveFailures: j.consecutiveFailures }));
    const queue = stats.queue.filter(keep).map((j) => ({ ...label(j), jobId: j.jobId, state: j.state, queuedForMs: j.queuedForMs }));
    const breakers = stats.breakers.filter(keep).map((b) => ({ ...label(b), jobId: b.jobId, failures: b.failures, nextAttemptAt: b.nextAttemptAt }));
    const modules = stats.modules.filter(keep).sort((a, b) => (b.avgDurationMs ?? 0) - (a.avgDurationMs ?? 0));

    const slowest = jobs.filter((j) => j.avgDurationMs !== null).sort((a, b) => b.avgDurationMs - a.avgDurationMs).slice(0, 5);
    const waiting = jobs.filter((j) => j.maxWaitMs > 0).sort((a, b) => b.maxWaitMs - a.maxWaitMs).slice(0, 5);
    return {
      enabled: true,
      limiter: stats.limiter, skipped: stats.skipped,
      modules, queue, breakers,
      suspects: { slowest, longestWaits: waiting, circuitOpen: breakers },
      jobs,
      ...(includePool ? { pool: connectors?.stats?.() ?? null } : {}),
    };
  };
}
