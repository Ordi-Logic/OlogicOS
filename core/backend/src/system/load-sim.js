import { monitorEventLoopDelay } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { staggerOffset } from '../events/scheduler.js';
import { createWriteBuffer } from '../module-loader/write-buffer.js';

const PROTOCOLS = ['ssh', 'snmp', 'http', 'db'];
const toMs = (ns) => Math.round((Number.isFinite(ns) ? ns : 0) / 1e4) / 100;
export const SIM_LIMITS = { minInstances: 10, maxInstances: 500, minDurationSec: 10, maxDurationSec: 120, minIntervalSec: 5, maxIntervalSec: 120 };
const OVERLOAD_P99_MS = 500, OVERLOAD_SECONDS = 5, VERDICT_OK_P99_MS = 100;

/**
 * Simulateur de charge (admin) : N instances VIRTUELLES, uniquement en mémoire (jamais dans module_instances ni le catalogue).
 * Chaque tick passe par le vrai limiteur du planificateur (hôte → protocole → global), émet un événement `info` sur le bus
 * (donc traverse le regroupement Socket.io) et écrit un échantillon via le tampon d'écriture dans `system_loadsim` (TTL 1 h, purgée à la fin).
 * ~10 % des cibles sont « injoignables » : après 3 échecs, circuit ouvert (60 s puis 120 s) comme le vrai breaker.
 * Auto-abandon si le p99 du lag dépasse 500 ms pendant 5 s consécutives.
 */
export function createLoadSimulator({ scheduler, bus, db = null, log = console, perfMonitor = null, limits = SIM_LIMITS, now = Date.now, latency = () => 20 + Math.random() * 130 }) {
  let run = null; // un seul run à la fois

  async function purge(runId) { try { await db?.collection('system_loadsim').deleteMany({ runId }); } catch { /* TTL purgera */ } }

  function status() {
    if (!run) return { state: 'idle', result: lastResult };
    return { state: 'running', runId: run.id, instances: run.n, durationSec: run.durationSec, startedAt: run.startedAt, elapsedSec: Math.round((now() - run.startedAt) / 1000), ticks: run.ticks, failures: run.failures, lagP99Ms: run.lastP99 };
  }
  let lastResult = null;

  async function start({ instances = 50, durationSec = 60, intervalSec = 30 } = {}) {
    const L = limits;
    const ok = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
    if (!ok(instances, L.minInstances, L.maxInstances) || !ok(durationSec, L.minDurationSec, L.maxDurationSec) || !ok(intervalSec, L.minIntervalSec, L.maxIntervalSec)) {
      throw Object.assign(new Error('paramètres hors bornes'), { statusCode: 400 });
    }
    if (run) throw Object.assign(new Error('simulation déjà en cours'), { statusCode: 409 });
    if (!scheduler?.runVirtual) throw Object.assign(new Error('planificateur indisponible'), { statusCode: 503 });

    const id = randomUUID();
    const hist = monitorEventLoopDelay({ resolution: 20 }); hist.enable();
    const buffer = db ? createWriteBuffer({ log }) : null;
    const col = db ? db.collection('system_loadsim') : null;
    if (col) { try { await col.createIndex({ ts: 1 }, { name: 'ts_ttl', expireAfterSeconds: 3600 }); } catch { /* non fatal */ } }
    const baseline = perfMonitor?.snapshot().current ?? null;
    const r = run = { id, n: instances, durationSec, startedAt: now(), ticks: 0, failures: 0, skipped: 0, lastP99: 0, stopping: null, timers: new Set(), samples: [], overloadSecs: 0 };
    const rssMin = { v: Infinity }, rssMax = { v: 0 };
    const cpu0 = process.cpuUsage(); const t0 = process.hrtime.bigint();

    const virt = Array.from({ length: instances }, (_, i) => ({
      key: `sim-${i}`, protocol: PROTOCOLS[i % PROTOCOLS.length], down: i % 10 === 9, failures: 0, busy: false, openUntil: 0, breakerOpened: false,
    }));
    const intervalMs = intervalSec * 1000;

    const tick = async (v) => {
      if (r.stopping) return;
      if (v.busy) { r.skipped++; return; }          // single-flight
      if (now() < v.openUntil) return;               // circuit ouvert : pas de tentative
      v.busy = true;
      try {
        const ok = await scheduler.runVirtual(v.key, v.protocol, async () => {
          await new Promise((res) => { const t = setTimeout(res, latency()); r.timers.add(t); t.unref?.(); });
          if (v.down) throw new Error('SIM_DOWN');
          return { cpu: Math.random(), mem: Math.random() * 100 };
        });
        v.failures = 0; r.ticks++;
        bus.emit({ type: 'system.sim.metric', moduleId: 'system', instanceId: v.key, severity: 'info', payload: { sim: true, runId: id, ...ok } });
        buffer?.add(col, { runId: id, instanceId: v.key, ts: new Date(), ...ok });
      } catch {
        r.failures++; v.failures++;
        if (v.failures >= 3) { v.openUntil = now() + (v.failures >= 4 ? 120_000 : 60_000); v.breakerOpened = true; }
      } finally { v.busy = false; }
    };

    const arm = (v, delay) => { const t = setTimeout(() => { r.timers.delete(t); if (r.stopping) return; tick(v).finally(() => {}); arm(v, intervalMs); }, delay); r.timers.add(t); t.unref?.(); };
    for (const v of virt) arm(v, staggerOffset(`${id}:${v.key}`, intervalMs, intervalMs));

    // Échantillonnage par seconde + garde-fou de surcharge.
    const sampler = setInterval(() => {
      const p99 = toMs(hist.percentile(99)); r.lastP99 = p99; hist.reset();
      const rss = Math.round(process.memoryUsage().rss / 1048576); rssMin.v = Math.min(rssMin.v, rss); rssMax.v = Math.max(rssMax.v, rss);
      r.samples.push(p99);
      r.overloadSecs = p99 > OVERLOAD_P99_MS ? r.overloadSecs + 1 : 0;
      if (r.overloadSecs >= OVERLOAD_SECONDS) stop('overload');
    }, 1000);
    sampler.unref?.();
    const deadline = setTimeout(() => stop('completed'), durationSec * 1000); deadline.unref?.();

    r.finish = async (reason) => {
      clearInterval(sampler); clearTimeout(deadline);
      for (const t of r.timers) clearTimeout(t);
      const elapsedSec = Number(process.hrtime.bigint() - t0) / 1e9;
      const cpu = process.cpuUsage(cpu0);
      const sorted = [...r.samples].sort((a, b) => a - b);
      const p99s = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))] : 0;
      hist.disable();
      await buffer?.stop(); await purge(id);
      const result = {
        runId: id, reason, instances, durationSec: Math.round(elapsedSec), intervalSec,
        lagMs: { baselineP99: baseline?.lagMs.p99 ?? null, p99Max: p99s, p50Median: sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0 },
        cpuPct: Math.round(((cpu.user + cpu.system) / 1000 / (elapsedSec * 1000)) * 1000) / 10,
        rssMB: { min: Number.isFinite(rssMin.v) ? rssMin.v : null, max: rssMax.v },
        ticks: r.ticks, throughputPerSec: Math.round((r.ticks / Math.max(1, elapsedSec)) * 10) / 10, failures: r.failures,
        skippedCycles: r.skipped, breakersOpened: virt.filter((v) => v.breakerOpened).length,
        verdict: reason === 'overload' ? 'overload' : p99s < VERDICT_OK_P99_MS ? 'ok' : 'degraded',
      };
      lastResult = result; run = null;
      return result;
    };
    function stop(reason) { if (r.stopping) return r.done; r.stopping = reason; r.done = r.finish(reason); return r.done; }
    r.stop = stop;
    return { runId: id, instances, durationSec };
  }

  return {
    start, status,
    /** Arrêt anticipé ; résout avec le résultat. */
    async stop() { return run ? run.stop('stopped') : lastResult; },
  };
}
