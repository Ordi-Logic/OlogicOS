import { parseDuration } from './duration.js';
import { createLimiter, targetKeyOf, protocolOf } from './limiter.js';
import { placementOf } from '../cluster/placement.js';

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const VALID_STATUS = new Set(['ok', 'degraded', 'down']);
/** Raison renvoyée par un module : un code, jamais du texte libre (qui pourrait porter un secret). */
const REASON_CODE = /^[A-Za-z0-9_.-]{1,60}$/;

/** Hash FNV-1a 32 bits + finalisation murmur : décalage déterministe (stable d'un redémarrage à l'autre). */
export function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  // Finalisation (murmur3 fmix32) : FNV-1a brasse mal les bits de poids faible sur des identifiants proches (ObjectId consécutifs).
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0; h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0; h ^= h >>> 16;
  return h >>> 0;
}
/** Décalage initial d'un job : hash(clé) mod min(intervalle, plafond). */
export function staggerOffset(key, intervalMs, capMs = intervalMs) {
  const span = Math.max(0, Math.min(intervalMs, capMs));
  return span ? hash32(key) % span : 0;
}

/**
 * Planificateur par instance. Une chaîne de setTimeout par (instance, job) :
 * pas de chevauchement possible, backoff exponentiel sur échecs, timeout par exécution.
 * Les réglages (intervalle, activation) sont persistés dans scheduled_jobs.
 * Un handler peut renvoyer { status: 'ok'|'degraded'|'down' } pour mettre à jour l'état de l'instance.
 */
export function createScheduler({
  registry, instancesRepo, jobsRepo, getInstance, bus, log,
  jobTimeoutMs = 60_000, minIntervalMs = 1000, maxIntervalMs = 7 * 86_400_000,
  maxBackoffFactor = 8, failuresBeforeDown = 3, maxJitterMs = 60_000,
  maxConcurrentJobs = 12, maxJobsPerHost = 1, protocolLimits, rearmJitterPct = 0.05,
  breakerBackoffMs = [60_000, 120_000, 300_000], // paliers du circuit breaker (le dernier se répète)
  breakerEnabled = true,
  lingerFactor = 5, // après un timeout, attente maximale (× jobTimeoutMs) de la fin réelle du handler avant d'autoriser une nouvelle exécution
  hostNode = null, // satellite qui héberge CE maître (maître secondaire en relais) : même machine que le nœud `null`
  getRemote = () => null, // hub des satellites : exécute à distance les jobs des instances déléguées (`satelliteId`)
}) {
  const limiter = createLimiter({ maxGlobal: maxConcurrentJobs, maxPerHost: maxJobsPerHost, ...(protocolLimits ? { protocolLimits } : {}) });
  const perf = { skipped: 0 };
  const state = new Map(); // `${instanceId}:${jobId}` → { doc, timer, running, instance }
  let stopped = false;
  const keyOf = (instanceId, jobId) => `${instanceId}:${jobId}`;

  const clearTimer = (st) => { if (st.timer) clearTimeout(st.timer); st.timer = null; };

  const circuitOpen = (doc) => breakerEnabled && doc.consecutiveFailures >= failuresBeforeDown;

  function delayFor(doc, jittered) {
    // Étalement déterministe au premier armement : hash(instance:job) mod min(intervalle, plafond).
    if (jittered) return staggerOffset(`${doc.instanceId}:${doc.jobId}`, doc.intervalMs, maxJitterMs);
    if (circuitOpen(doc) && breakerBackoffMs.length) {
      // Circuit ouvert : paliers 2 min, 5 min… (jamais plus rapide que l'intervalle configuré).
      const step = Math.min(doc.consecutiveFailures - failuresBeforeDown, breakerBackoffMs.length - 1);
      return Math.max(doc.intervalMs, breakerBackoffMs[step]);
    }
    const factor = doc.consecutiveFailures > 0 ? Math.min(2 ** doc.consecutiveFailures, maxBackoffFactor) : 1;
    // Cycle nominal : ±5 % pour éviter que les chaînes se réalignent avec le temps (désactivé si maxJitterMs = 0).
    if (factor === 1 && maxJitterMs > 0 && rearmJitterPct > 0) return Math.round(doc.intervalMs * (1 + (Math.random() * 2 - 1) * rearmJitterPct));
    return doc.intervalMs * factor;
  }

  /** Mesures glissantes (EWMA + 20 dernières durées pour le p95) pour le diagnostic. */
  function record(st, durationMs, waitMs, failed) {
    const m = st.metrics ??= { runs: 0, failures: 0, ewmaMs: null, recent: [], lastWaitMs: 0, maxWaitMs: 0 };
    m.runs++; if (failed) m.failures++;
    m.ewmaMs = m.ewmaMs === null ? durationMs : Math.round(m.ewmaMs * 0.8 + durationMs * 0.2);
    m.recent.push(durationMs); if (m.recent.length > 20) m.recent.shift();
    m.lastWaitMs = waitMs; m.maxWaitMs = Math.max(m.maxWaitMs, waitMs);
  }

  function arm(st, delay) {
    clearTimer(st);
    if (stopped || !st.doc.enabled) return;
    st.nextRunAt = new Date(Date.now() + delay);
    st.timer = setTimeout(() => execute(st, { tick: true }).catch((e) => log.error({ err: e.message }, 'Erreur planificateur')), delay);
    st.timer.unref?.();
  }

  async function execute(st, { manual = false, tick = false } = {}) {
    // Single-flight : un tick de timer pendant une collecte en cours est ignoré (compté), la collecte en cours réarme elle-même.
    if (tick && (st.running || st.queued)) { st.skipped = (st.skipped ?? 0) + 1; perf.skipped++; return { status: 'skipped', error: null, durationMs: 0, result: undefined }; }
    if (st.running || st.queued) { st.skipped = (st.skipped ?? 0) + 1; perf.skipped++; throw httpError(409, 'Job déjà en cours'); }
    // Une exécution expirée dont le handler tourne encore : pas de seconde exécution en parallèle (plafonné par `lingerUntil`).
    if (st.lingerUntil > Date.now()) {
      st.skipped = (st.skipped ?? 0) + 1; perf.skipped++;
      if (!tick) throw httpError(409, 'Job déjà en cours');
      arm(st, delayFor(st.doc, false));
      return { status: 'skipped', error: null, durationMs: 0, result: undefined };
    }
    st.queued = true; st.queuedAt = Date.now();
    const { doc } = st;
    const entry = registry.get(doc.moduleId);
    const manifestJob = entry?.status === 'loaded' ? entry.manifest.jobs.find((j) => j.id === doc.jobId) : null;
    let outcome = 'error', error = null, result, started = Date.now(), waited = 0, skipped = false;
    try {
      const handler = manifestJob && entry.handlers.jobs[manifestJob.handler];
      if (!handler) throw new Error('handler introuvable ou module indisponible');
      const instance = await getInstance(doc.instanceId, doc.moduleId);
      const hostKey = targetKeyOf(instance.config, entry.manifest.targetKey);
      const satId = instance.satelliteId ? String(instance.satelliteId) : null;
      const place = placementOf(instance);
      // Le maître en relais et son satellite sont la même machine : une seule exécution (sinon conflit de ports).
      if (hostNode && place.nodes.length > 1 && place.nodes.includes(hostNode)) place.nodes = place.nodes.filter((n) => n !== null);
      const replicated = place.mode === 'replicated';
      const hub = satId || replicated ? getRemote() : null;
      /** Réplication : le job s'exécute sur chaque nœud en ligne (le module voit `satelliteId` = SON nœud) ; résultat agrégé par nœud. */
      const runReplicated = async (ac) => {
        const keyOfNode = (n) => n ?? 'master';
        const online = place.nodes.filter((n) => n === null || hub?.isOnline(n));
        const settled = await Promise.all(online.map(async (n) => {
          const inst = { ...instance, satelliteId: n };
          const t0 = Date.now();
          try {
            const r = n === null
              ? await limiter.run(hostKey, async () => handler(inst, entry.ctx, { signal: ac.signal }), { protocol: protocolOf(entry.manifest.connectors) })
              : await hub.runJob(n, { moduleId: doc.moduleId, jobId: doc.jobId, handler: manifestJob.handler, instance: inst, timeoutMs: jobTimeoutMs, signal: ac.signal });
            return { node: keyOfNode(n), ok: true, status: VALID_STATUS.has(r?.status) ? r.status : 'ok', result: r, ms: Date.now() - t0 };
          } catch (e) { return { node: keyOfNode(n), ok: false, status: 'down', error: String(e.message ?? e).slice(0, 200), ms: Date.now() - t0 }; }
        }));
        const now = new Date();
        const nodeState = {};
        for (const n of place.nodes) nodeState[keyOfNode(n)] = { status: 'unknown', online: false, lastRunAt: null };
        for (const r of settled) nodeState[r.node] = { status: r.status, online: true, lastRunAt: now, durationMs: r.ms, ...(r.error ? { error: r.error } : {}) };
        Promise.resolve().then(() => instancesRepo.update?.(doc.instanceId, { set: { placementState: nodeState }, unset: {} })).catch(() => {});
        const up = settled.filter((r) => r.ok && r.status !== 'down');
        if (!settled.length) return null; // aucun nœud en ligne : pause
        if (!up.length) throw new Error(settled.find((r) => r.error)?.error ?? 'NODES_DOWN');
        const allGood = up.length === place.nodes.length && up.every((r) => r.status === 'ok');
        const prev = (up.find((r) => r.status === 'ok') ?? up[0]).result;
        return { ...(prev && typeof prev === 'object' ? prev : {}), status: allGood ? 'ok' : 'degraded', nodes: nodeState };
      };
      const body = async () => {
        // Désactivé / supprimé / arrêté pendant l'attente en file : on ne lance rien.
        if (stopped || state.get(keyOf(doc.instanceId, doc.jobId)) !== st || (!manual && !st.doc.enabled)) { skipped = true; return; }
        // Satellite hors ligne : la collecte est en pause (l'équipement n'est pas joignable depuis ici), sans compter d'échec.
        if ((!replicated && satId && !hub?.isOnline(satId)) || (replicated && !place.nodes.some((n) => n === null || hub?.isOnline(n)))) {
          skipped = true; st.queued = false; arm(st, st.doc.intervalMs);
          if (!st.offlineMarked) { st.offlineMarked = true; instancesRepo.setStatus(doc.instanceId, 'unknown').catch(() => {}); }
          return;
        }
        st.offlineMarked = false;
        // Le délai d'exécution ne démarre qu'ici : l'attente en file n'est jamais comptée.
        st.running = true; st.queued = false; started = Date.now();
        const ac = new AbortController();
        let timer, work;
        try {
          work = (async () => (replicated
            ? runReplicated(ac)
            : satId
            ? hub.runJob(satId, { moduleId: doc.moduleId, jobId: doc.jobId, handler: manifestJob.handler, instance, timeoutMs: jobTimeoutMs, signal: ac.signal })
            : handler(instance, entry.ctx, { signal: ac.signal })))();
          result = await Promise.race([
            work,
            new Promise((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(new Error(`timeout après ${jobTimeoutMs} ms`)); }, jobTimeoutMs); }),
          ]);
          outcome = 'ok';
          if ((result?.status === 'down' || result?.status === 'degraded') && typeof result.error === 'string' && REASON_CODE.test(result.error)) error = result.error;
        } catch (e) {
          error = String(e.message ?? e).slice(0, 500);
          if (ac.signal.aborted && work) {
            const until = Date.now() + jobTimeoutMs * lingerFactor;
            st.lingerUntil = until;
            work.catch(() => {}).then(() => { if (st.lingerUntil === until) st.lingerUntil = 0; });
          }
        } finally { clearTimeout(timer); }
      };
      // Instance déléguée : le satellite applique ses propres limites de concurrence (hôte, protocole, global) ; le maître n'y consomme aucun slot.
      if (satId || replicated) await body();
      else await limiter.run(hostKey, body, { onStart: (w) => { waited = w; }, protocol: protocolOf(entry.manifest.connectors) });
    } catch (e) {
      error = String(e.message ?? e).slice(0, 500);
    }
    st.queued = false;
    if (skipped) { st.running = false; return { status: 'skipped', error: null, durationMs: 0, result: undefined }; }
    const duration = Date.now() - started;
    const prevFailures = doc.consecutiveFailures;
    // Une cible injoignable est un *résultat* (status 'down') : elle compte aussi pour le circuit breaker.
    const failed = outcome === 'error' || result?.status === 'down';
    const failures = failed ? prevFailures + 1 : 0;
    record(st, duration, waited, failed);
    st.doc = { ...doc, consecutiveFailures: failures, lastRunAt: new Date(started), lastStatus: outcome, lastDurationMs: duration, lastError: error };

    const base = { moduleId: doc.moduleId, instanceId: doc.instanceId };
    try {
      let instStatus = null;
      if (outcome === 'ok') instStatus = VALID_STATUS.has(result?.status) ? result.status : 'ok';
      else if (failures >= failuresBeforeDown) instStatus = 'down';
      if (instStatus) await instancesRepo.setStatus(doc.instanceId, instStatus, outcome === 'ok' ? new Date() : undefined);

      if (failed && failures === failuresBeforeDown) {
        bus.emit({ ...base, type: 'core.job.failed', severity: 'warning', payload: { jobId: doc.jobId, failures, error, circuit: 'open' } });
      } else if (!failed && prevFailures >= failuresBeforeDown) {
        bus.emit({ ...base, type: 'core.job.recovered', severity: 'info', persist: true, payload: { jobId: doc.jobId } });
      }
      st.running = false;
      if (state.get(keyOf(doc.instanceId, doc.jobId)) === st) arm(st, delayFor(st.doc, false));
      await jobsRepo.update(doc._id, {
        lastRunAt: st.doc.lastRunAt, lastStatus: outcome, lastDurationMs: duration, lastError: error,
        consecutiveFailures: failures, nextRunAt: st.nextRunAt ?? null,
      });
    } catch (e) {
      log.error({ err: e.message, job: doc.jobId }, 'Enregistrement du résultat du job impossible');
    } finally {
      st.running = false;
    }
    return { status: outcome, error, durationMs: duration, result };
  }

  const unscheduleInstance = (instanceId) => {
    for (const [k, st] of state) if (st.doc.instanceId === String(instanceId)) { clearTimer(st); state.delete(k); }
  };

  /** (Re)synchronise les jobs d'une instance avec le manifeste et son état activé/désactivé. */
  async function syncInstance(instanceId) {
    const id = String(instanceId);
    const instance = await instancesRepo.findById(id).catch(() => null);
    const entry = instance && registry.get(instance.moduleId);
    if (!instance || !instance.enabled || entry?.status !== 'loaded') {
      unscheduleInstance(id);
      return;
    }
    const jobs = entry.manifest.jobs ?? [];
    await jobsRepo.deleteExcept(id, jobs.map((j) => j.id));
    const wanted = new Set(jobs.map((j) => keyOf(id, j.id)));
    for (const [k, st] of state) if (st.doc.instanceId === id && !wanted.has(k)) { clearTimer(st); state.delete(k); }

    for (const job of jobs) {
      let intervalMs;
      try { intervalMs = parseDuration(job.defaultInterval ?? '60s'); } catch { intervalMs = 60_000; }
      intervalMs = Math.max(intervalMs, minIntervalMs);
      const doc = await jobsRepo.ensure({ moduleId: instance.moduleId, instanceId: id, jobId: job.id, intervalMs });
      const k = keyOf(id, job.id);
      const existing = state.get(k);
      if (existing) { existing.doc = doc; if (!existing.running && !existing.queued && !existing.timer) arm(existing, delayFor(doc, true)); continue; }
      const st = { doc, timer: null, running: false, nextRunAt: null };
      state.set(k, st);
      arm(st, delayFor(doc, true)); // jitter initial : évite que tout démarre en même temps
    }
  }

  return {
    async start() {
      stopped = false;
      for (const inst of await instancesRepo.list({})) {
        await syncInstance(inst._id).catch((e) => log.error({ err: e.message, instance: String(inst._id) }, 'Synchro jobs échouée'));
      }
    },
    stop() {
      stopped = true;
      for (const st of state.values()) clearTimer(st);
      state.clear();
    },
    /** Réglages à chaud (paramètres système) : pris en compte dès la prochaine exécution / replanification. */
    applyTuning(t = {}) {
      if (Number.isInteger(t.maxConcurrentJobs) && t.maxConcurrentJobs > 0) limiter.setMaxGlobal(t.maxConcurrentJobs);
      if (t.protocolLimits && typeof t.protocolLimits === 'object') limiter.setProtocolLimits(t.protocolLimits);
      if (Number.isFinite(t.jobTimeoutMs) && t.jobTimeoutMs > 0) jobTimeoutMs = t.jobTimeoutMs;
      if (Number.isInteger(t.failuresBeforeDown) && t.failuresBeforeDown > 0) failuresBeforeDown = t.failuresBeforeDown;
      if (typeof t.breakerEnabled === 'boolean') breakerEnabled = t.breakerEnabled;
    },
    getTuning: () => ({ maxConcurrentJobs: limiter.stats().maxGlobal, jobTimeoutMs, failuresBeforeDown, breakerEnabled, protocolLimits: Object.fromEntries(Object.entries(limiter.stats().protocols).map(([k, v]) => [k, v.max])) }),
    syncInstance,
    removeInstance: async (instanceId) => { unscheduleInstance(instanceId); await jobsRepo.deleteForInstance(instanceId); },

    /** Modifie intervalle / activation d'un job (persisté) puis le replanifie. */
    async updateJob(jobDocId, { enabled, intervalMs }) {
      const doc = await jobsRepo.findById(jobDocId).catch(() => null);
      if (!doc) throw httpError(404, 'Job introuvable');
      const set = {};
      if (enabled !== undefined) {
        if (typeof enabled !== 'boolean') throw httpError(400, 'enabled: booléen attendu');
        set.enabled = enabled;
      }
      if (intervalMs !== undefined) {
        const manifestJob = registry.get(doc.moduleId)?.manifest?.jobs?.find((j) => j.id === doc.jobId);
        if (manifestJob?.configurable === false) throw httpError(409, 'Intervalle non configurable pour ce job');
        if (!Number.isInteger(intervalMs) || intervalMs < minIntervalMs || intervalMs > maxIntervalMs) {
          throw httpError(400, `intervalMs: entier entre ${minIntervalMs} et ${maxIntervalMs}`);
        }
        set.intervalMs = intervalMs;
      }
      const updated = await jobsRepo.update(doc._id, set);
      const st = state.get(keyOf(doc.instanceId, doc.jobId));
      if (st) { st.doc = updated; if (!st.running && !st.queued) { if (updated.enabled) arm(st, delayFor(updated, false)); else { clearTimer(st); st.nextRunAt = null; } } }
      return updated;
    },

    /** Exécution immédiate (manuelle ou depuis un module via ctx.scheduler.runNow). */
    async runNow(moduleId, jobId, instanceId) {
      const st = state.get(keyOf(String(instanceId), jobId));
      if (!st || st.doc.moduleId !== moduleId) throw httpError(404, 'Job introuvable pour cette instance (instance désactivée ?)');
      clearTimer(st);
      const outcome = await execute(st, { manual: true });
      return outcome;
    },
    /** Exécute `fn` à travers le vrai limiteur (hôte → protocole → global) : sert au simulateur de charge, sans état ni persistance. */
    runVirtual: (hostKey, protocol, fn, opts) => limiter.run(hostKey, fn, { protocol, ...opts }),
    nextRun: (instanceId, jobId) => state.get(keyOf(String(instanceId), jobId))?.nextRunAt ?? null,
    /** Diagnostic : file d'attente, durées, instances en circuit breaker, compteurs. Aucune donnée sensible. */
    getStats() {
      const jobs = []; const breakers = [];
      for (const st of state.values()) {
        const m = st.metrics;
        const sorted = m ? [...m.recent].sort((a, b) => a - b) : [];
        const entry = {
          moduleId: st.doc.moduleId, instanceId: st.doc.instanceId, jobId: st.doc.jobId, intervalMs: st.doc.intervalMs, enabled: st.doc.enabled,
          state: st.running ? 'running' : st.queued ? 'queued' : st.timer ? 'scheduled' : 'idle',
          queuedForMs: st.queued ? Date.now() - st.queuedAt : 0,
          runs: m?.runs ?? 0, failures: m?.failures ?? 0, skipped: st.skipped ?? 0,
          avgDurationMs: m?.ewmaMs ?? null, p95DurationMs: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : null,
          lastWaitMs: m?.lastWaitMs ?? 0, maxWaitMs: m?.maxWaitMs ?? 0,
          skippedCycles: st.skipped ?? 0, circuit: circuitOpen(st.doc) ? (st.running ? 'half-open' : 'open') : 'closed',
          lastStatus: st.doc.lastStatus ?? null, consecutiveFailures: st.doc.consecutiveFailures, nextRunAt: st.nextRunAt ?? null,
        };
        jobs.push(entry);
        if (circuitOpen(st.doc)) breakers.push({ moduleId: entry.moduleId, instanceId: entry.instanceId, jobId: entry.jobId, failures: entry.consecutiveFailures, nextAttemptAt: entry.nextRunAt, lastError: st.doc.lastError ?? null });
      }
      const byModule = {};
      for (const j of jobs) {
        const a = byModule[j.moduleId] ??= { jobs: 0, runs: 0, totalAvg: 0, withAvg: 0, queued: 0, running: 0 };
        a.jobs++; a.runs += j.runs;
        if (j.avgDurationMs !== null) { a.totalAvg += j.avgDurationMs; a.withAvg++; }
        if (j.state === 'queued') a.queued++;
        if (j.state === 'running') a.running++;
      }
      return {
        limiter: limiter.stats(), skipped: perf.skipped, skippedCycles: perf.skipped, jobs,
        queue: jobs.filter((j) => j.state === 'queued' || j.state === 'running'),
        modules: Object.entries(byModule).map(([moduleId, a]) => ({ moduleId, jobs: a.jobs, runs: a.runs, avgDurationMs: a.withAvg ? Math.round(a.totalAvg / a.withAvg) : null, queued: a.queued, running: a.running })),
        breakers,
      };
    },
    _state: state,
  };
}
