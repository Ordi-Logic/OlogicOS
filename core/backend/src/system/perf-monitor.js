import { monitorEventLoopDelay } from 'node:perf_hooks';

const toMs = (ns) => Math.round((Number.isFinite(ns) ? ns : 0) / 1e4) / 100; // ns → ms, 2 décimales

/** Instantané du processus : lag de la boucle d'événements (histogramme réinitialisé), mémoire, CPU. */
export function createPerfMonitor({ intervalMs = 5000, historySize = 60, resolutionMs = 20 } = {}) {
  const histogram = monitorEventLoopDelay({ resolution: resolutionMs });
  const history = [];
  let timer = null, lastCpu = null, lastAt = 0;

  function sample() {
    const now = Date.now();
    const cpu = process.cpuUsage();
    const elapsedUs = Math.max(1, (now - (lastAt || now - intervalMs)) * 1000);
    const cpuPct = lastCpu ? Math.round(((cpu.user - lastCpu.user + cpu.system - lastCpu.system) / elapsedUs) * 1000) / 10 : 0;
    lastCpu = cpu; lastAt = now;
    const mem = process.memoryUsage();
    const point = {
      ts: now,
      lagMs: { mean: toMs(histogram.mean), p50: toMs(histogram.percentile(50)), p99: toMs(histogram.percentile(99)), max: toMs(histogram.max) },
      heapUsedMB: Math.round(mem.heapUsed / 1048576), heapTotalMB: Math.round(mem.heapTotal / 1048576), rssMB: Math.round(mem.rss / 1048576),
      cpuPct,
    };
    histogram.reset();
    history.push(point); if (history.length > historySize) history.shift();
    return point;
  }

  return {
    start() { if (timer) return; histogram.enable(); lastAt = Date.now(); lastCpu = process.cpuUsage(); timer = setInterval(sample, intervalMs); timer.unref?.(); },
    stop() { clearInterval(timer); timer = null; histogram.disable(); },
    sample,
    /** Dernier point + historique (≈ 5 min par défaut). */
    snapshot() { return { current: history.at(-1) ?? sample(), history: [...history], intervalMs, uptimeSec: Math.round(process.uptime()) }; },
  };
}

/**
 * Vue `/api/system/performance` : télémétrie Node + planificateur (workers, file, breakers, protocoles, durée par module) + pools.
 * Aucune IP, URL, identifiant ni secret : compteurs et noms de module seulement.
 */
export function createPerformanceProvider({ monitor, scheduler, connectors, getInstanceCount = async () => null, getSimulation = () => null }) {
  return async function getPerformance() {
    const node = monitor.snapshot();
    const stats = scheduler?.getStats?.();
    return {
      node,
      scheduler: stats ? {
        enabled: true,
        instances: await getInstanceCount().catch(() => null),
        jobs: stats.jobs.length,
        workers: { running: stats.limiter.running, max: stats.limiter.maxGlobal },
        queue: { waiting: stats.limiter.waitingGlobal + stats.limiter.waitingHosts, queuedJobs: stats.queue.filter((j) => j.state === 'queued').length },
        protocols: stats.limiter.protocols,
        skippedCycles: stats.skippedCycles,
        breakers: { open: stats.breakers.length },
        modules: stats.modules.map((m) => ({ moduleId: m.moduleId, jobs: m.jobs, avgDurationMs: m.avgDurationMs, queued: m.queued, running: m.running })),
      } : { enabled: false },
      pool: connectors?.stats?.() ?? null,
      simulation: getSimulation(),
    };
  };
}
