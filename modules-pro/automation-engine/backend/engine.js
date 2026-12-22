import { randomUUID } from 'node:crypto';
import { evaluate } from './conditions.js';
import { runAction } from './actions.js';
import { nextAfter, parseCron } from './cron.js';
import { eventMatches } from './validate.js';
import { bound, redact } from './redact.js';
import { open, sha256 } from './store.js';

const PREFIX = 'automation-engine.';
const HOUR = 3_600_000;
const SKIPPED = new Set(['skipped_cooldown', 'skipped_rate_limit', 'skipped_depth', 'skipped_condition']);

/**
 * Moteur d'exécution : écoute le bus (ctx.events.onAny), planifie le cron (tick), applique cooldown, coupe-circuit
 * horaire et limite de profondeur, évalue les conditions, exécute la chaîne d'actions et journalise chaque run.
 */
export function createEngine(ctx, store, { maxConcurrentRuns = 5, runTimeoutSec = 600, now = () => Date.now() } = {}) {
  const rules = new Map();      // id → règle OUVERTE (secrets déchiffrés, mémoire seulement)
  const states = new Map();     // id → { lastTriggeredAt, hits: [ms], pending }
  const nextAt = new Map();     // id → ms (planification)
  const samples = new Map();    // type d'événement → dernier payload expurgé
  const lastSkip = new Map();   // `${ruleId}:${status}` → { runId, count, ts }
  const live = new Map();       // runId → AbortController
  const cfg = { maxConcurrentRuns, runTimeoutSec };
  let active = 0; const waiting = [];
  let unsub = null; let stopped = false;

  const acquire = () => (active < cfg.maxConcurrentRuns ? (active++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
  const release = () => { const n = waiting.shift(); if (n) n(); else active--; };

  const toolsMap = () => new Map(ctx.mcp.listTools({ actor: 'engine' }).filter((t) => !t.name.startsWith('automation_engine_')).map((t) => [t.name, t]));

  async function reload() {
    rules.clear();
    for (const doc of await store.listRules()) {
      try { rules.set(doc._id, open(ctx, doc)); } catch (e) { ctx.logger.error({ rule: doc._id, err: e.code ?? 'decrypt' }, 'Règle illisible (secrets)'); }
    }
    for (const id of nextAt.keys()) if (!rules.has(id)) nextAt.delete(id);
  }
  const refresh = async (id) => {
    const doc = await store.getRule(id);
    if (doc) rules.set(id, open(ctx, doc)); else { rules.delete(id); nextAt.delete(id); states.delete(id); }
    nextAt.delete(id);
  };

  async function stateOf(id) {
    let st = states.get(id);
    if (!st) { const saved = await store.getState(id); st = { lastTriggeredAt: saved?.lastTriggeredAt ?? 0, hits: saved?.hits ?? [], pending: false }; states.set(id, st); }
    return st;
  }

  async function recordSkip(rule, status, trigger, depth, extra = {}) {
    const key = `${rule._id}:${status}`;
    const prev = lastSkip.get(key);
    if (prev && now() - prev.ts < 60_000) { // rafale : on incrémente le compteur du run déjà journalisé
      prev.count++; prev.ts = now();
      await store.updateRun(prev.runId, { suppressed: prev.count - 1 }).catch(() => {});
      return null;
    }
    const run = { _id: randomUUID(), ruleId: rule._id, ruleName: rule.name, dryRun: false, depth, trigger, status, startedAt: new Date(), finishedAt: new Date(), durationMs: 0, steps: [], suppressed: 0, ...extra };
    lastSkip.set(key, { runId: run._id, count: 1, ts: now() });
    await store.insertRun(run);
    return run;
  }

  const emitRun = (run) => ctx.events.emit('automation-engine.run-updated', { runId: run._id, ruleId: run.ruleId, ruleName: run.ruleName, status: run.status, dryRun: run.dryRun, stepsDone: run.steps.filter((s) => s.status !== 'running').length }, {});

  /**
   * Cœur : déclenche une règle. `source` = { type, eventType?, moduleId?, instanceId?, severity?, payload }.
   * Options : dryRun (aucun effet, ne consomme ni cooldown ni coupe-circuit), manual (ignore cooldown/plafond).
   * Retourne le run (ou null si une rafale a été fusionnée dans un run « skipped » existant).
   */
  async function fire(rule, source, { dryRun = false, manual = false, depth = 0, onRunId } = {}) {
    const trigger = { type: source.type, eventType: source.eventType ?? null, moduleId: source.moduleId ?? null, instanceId: source.instanceId ?? null, payload: bound(source.payload ?? {}, 8000) };
    const t = now();
    if (depth > rule.executionDepthLimit) {
      ctx.events.emit('automation-engine.action', { kind: 'depth-limit', ruleId: rule._id, ruleName: rule.name, depth }, { severity: 'warning', persist: true });
      return recordSkip(rule, 'skipped_depth', trigger, depth);
    }
    const st = await stateOf(rule._id);
    if (!dryRun && !manual) {
      if (st.pending || (rule.cooldownSec > 0 && t - st.lastTriggeredAt < rule.cooldownSec * 1000)) return recordSkip(rule, 'skipped_cooldown', trigger, depth);
      st.hits = st.hits.filter((h) => t - h < HOUR);
      if (st.hits.length >= rule.maxExecutionsPerHour) {
        const first = !lastSkip.has(`${rule._id}:skipped_rate_limit`) || t - lastSkip.get(`${rule._id}:skipped_rate_limit`).ts >= 60_000;
        if (first) ctx.events.emit('automation-engine.action', { kind: 'rate-limit', ruleId: rule._id, ruleName: rule.name, maxExecutionsPerHour: rule.maxExecutionsPerHour }, { severity: 'warning', persist: true });
        return recordSkip(rule, 'skipped_rate_limit', trigger, depth);
      }
      st.pending = true; // réservation : deux événements simultanés ne passent pas tous les deux
    }
    const tools = toolsMap();
    const scope = { trigger: { type: source.type, eventType: source.eventType ?? null, moduleId: source.moduleId ?? null, instanceId: source.instanceId ?? null, severity: source.severity ?? null, payload: source.payload ?? {}, ts: new Date(t).toISOString() }, steps: {}, rule: { id: rule._id, name: rule.name }, now: new Date(t).toISOString() };
    const callRead = (name, args) => {
      const def = tools.get(name);
      if (!def?.readOnly) return Promise.resolve({ found: false });
      if (def.moduleId === null) delete args.instanceId;
      return ctx.mcp.callTool(name, args, { actor: `rule:${rule._id}`, readOnly: true });
    };
    let cond;
    try { cond = await evaluate(rule.conditions, scope, { now: new Date(t), callTool: callRead, dryRun }); }
    catch { cond = { pass: false, details: [] }; }
    if (!cond.pass) {
      st.pending = false;
      if (dryRun) { const run = { _id: randomUUID(), ruleId: rule._id, ruleName: rule.name, dryRun: true, depth, trigger, status: 'dry_run', conditions: cond, wouldRun: false, startedAt: new Date(t), finishedAt: new Date(), durationMs: 0, steps: [] }; await store.insertRun(run); return run; }
      return recordSkip(rule, 'skipped_condition', trigger, depth, { conditions: cond });
    }
    if (!dryRun && !manual) { st.lastTriggeredAt = t; st.hits.push(t); st.pending = false; await store.saveState(rule._id, { lastTriggeredAt: st.lastTriggeredAt, hits: st.hits }).catch(() => {}); }

    const run = { _id: randomUUID(), ruleId: rule._id, ruleName: rule.name, dryRun, depth, trigger, status: 'running', conditions: cond, startedAt: new Date(t), steps: [] };
    await store.insertRun(run);
    onRunId?.(run._id);
    emitRun(run);
    await acquire();
    const ac = new AbortController(); live.set(run._id, ac);
    const timer = setTimeout(() => ac.abort(), cfg.runTimeoutSec * 1000); timer.unref?.();
    const rc = { id: run._id, depth, ruleId: rule._id, signal: ac.signal, dryRun, tools };
    let okCount = 0; let errCount = 0; let stopped_ = false;
    const exec = async (step, parentId) => {
      const rec = { stepId: step.stepId, name: step.name, type: step.type, ...(parentId ? { parentId } : {}), status: 'running', startedAt: new Date() };
      run.steps.push(rec);
      const r = await runAction(step, scope, rc, ctx);
      const { raw, durationMs, ...pub } = r;
      Object.assign(rec, pub, { durationMs });
      scope.steps[step.stepId] = { output: raw ?? r.output ?? null, status: r.status };
      return r;
    };
    try {
      for (const step of rule.actions) {
        if (ac.signal.aborted) throw new Error('CANCELLED');
        let failed = false;
        if (step.type === 'parallel') {
          const group = { stepId: step.stepId, name: step.name, type: 'parallel', status: 'running', startedAt: new Date() };
          run.steps.push(group);
          const results = await Promise.all(step.steps.map((c) => exec(c, step.stepId)));
          failed = results.some((x) => x.status === 'error');
          group.status = failed ? 'error' : (dryRun ? 'would_run' : 'ok');
          results.forEach((x) => { if (x.status === 'error') errCount++; else okCount++; });
        } else {
          const r = await exec(step);
          failed = r.status === 'error';
          if (failed) errCount++; else okCount++;
        }
        await store.updateRun(run._id, { steps: run.steps }).catch(() => {});
        emitRun(run);
        if (failed && step.onError !== 'continue' && !dryRun) { stopped_ = true; break; } // simulation : on liste tous les problèmes
      }
      run.status = dryRun ? 'dry_run' : errCount === 0 ? 'success' : okCount > 0 ? 'partial' : 'failed';
      if (dryRun) { run.wouldRun = true; run.hasErrors = errCount > 0; }
    } catch (e) {
      run.status = 'failed'; run.error = e.message === 'CANCELLED' ? 'CANCELLED' : 'RUN_ERROR';
      for (const s of run.steps) if (s.status === 'running') s.status = 'error', s.error = 'CANCELLED';
    } finally {
      clearTimeout(timer); live.delete(run._id); release();
    }
    run.finishedAt = new Date(); run.durationMs = run.finishedAt - run.startedAt; run.stopped = stopped_;
    await store.updateRun(run._id, { status: run.status, steps: run.steps, finishedAt: run.finishedAt, durationMs: run.durationMs, error: run.error ?? null, wouldRun: run.wouldRun, hasErrors: run.hasErrors ?? false }).catch(() => {});
    if (!dryRun) {
      const doc = await store.getRule(rule._id);
      if (doc) await store.saveRule({ ...doc, stats: { runs: (doc.stats?.runs ?? 0) + 1, lastRunAt: run.finishedAt, lastStatus: run.status, lastTriggeredAt: new Date(t) } }).catch(() => {});
    }
    emitRun(run);
    return run;
  }

  async function handleEvent(ev) {
    if (stopped || !ev?.type || ev.type.startsWith(PREFIX)) return;
    if (!samples.has(ev.type) && samples.size >= 500) samples.delete(samples.keys().next().value);
    samples.set(ev.type, { payload: bound(ev.payload ?? {}, 2000), moduleId: ev.moduleId ?? null, severity: ev.severity, ts: ev.ts });
    const depth = ev.origin ? ev.origin.depth + 1 : 0;
    for (const rule of rules.values()) {
      const tr = rule.trigger;
      if (!rule.enabled || tr.type !== 'module_event' || !eventMatches(tr.eventType, ev.type)) continue;
      if (tr.sourceModuleId && tr.sourceModuleId !== ev.moduleId) continue;
      if (tr.sourceInstanceId && tr.sourceInstanceId !== ev.instanceId) continue;
      fire(rule, { type: 'module_event', eventType: ev.type, moduleId: ev.moduleId, instanceId: ev.instanceId, severity: ev.severity, payload: ev.payload }, { depth })
        .catch((e) => ctx.logger.error({ rule: rule._id, err: e.message }, 'Déclenchement en erreur'));
    }
  }

  return {
    cfg,
    setClock: (fn) => { now = fn; }, // tests uniquement
    async start() {
      stopped = false;
      const n = await store.markInterrupted().catch(() => 0);
      if (n) ctx.logger.warn({ count: n }, 'Exécutions interrompues par un redémarrage');
      await reload();
      unsub = ctx.events.onAny((ev) => { handleEvent(ev); });
    },
    stop() { stopped = true; unsub?.(); for (const ac of live.values()) ac.abort(); },
    reload, refresh, fire, toolsMap,
    /** Lance sans attendre la fin : résout dès que le run existe → { runId, run?, promise }. */
    launch(rule, source, opts = {}) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const p = fire(rule, source, { ...opts, onRunId: (id) => { if (!settled) { settled = true; resolve({ runId: id, promise: p }); } } });
        p.then((run) => { if (!settled) { settled = true; resolve({ runId: run?._id ?? null, run, promise: p }); } }, reject);
      });
    },
    sample: (type) => samples.get(type) ?? null,
    samples: () => Object.fromEntries([...samples].map(([k, v]) => [k, v.payload])),
    getRule: (id) => rules.get(String(id)) ?? null,
    cancel: (runId) => { const ac = live.get(runId); ac?.abort(); return Boolean(ac); },

    /** Webhook entrant : jeton opaque → règle (404 uniforme côté route si null). */
    async trigger(token, payload) {
      const h = sha256(String(token));
      const rule = [...rules.values()].find((r) => r.enabled && r.trigger.type === 'webhook' && r.trigger.tokenHash === h);
      if (!rule) return null;
      fire(rule, { type: 'webhook', payload: payload ?? {} }).catch((e) => ctx.logger.error({ rule: rule._id, err: e.message }, 'Webhook en erreur'));
      return { ruleId: rule._id };
    },

    /** Job tick (5 s) : planification (cron / intervalle fixe). Un seul rattrapage si le tick a pris du retard. */
    async tick() {
      const t = now();
      for (const rule of rules.values()) {
        const tr = rule.trigger;
        if (!rule.enabled || tr.type !== 'schedule') { nextAt.delete(rule._id); continue; }
        let due = nextAt.get(rule._id);
        if (due === undefined) {
          due = tr.cron ? nextAfter(parseCron(tr.cron), new Date(t))?.getTime() : t + tr.everySec * 1000;
          if (due === undefined || due === null) continue;
          nextAt.set(rule._id, due);
        }
        if (t >= due) {
          nextAt.set(rule._id, tr.cron ? nextAfter(parseCron(tr.cron), new Date(t))?.getTime() ?? Infinity : t + tr.everySec * 1000);
          fire(rule, { type: 'schedule', payload: { scheduledFor: new Date(due).toISOString() } }).catch((e) => ctx.logger.error({ rule: rule._id, err: e.message }, 'Planification en erreur'));
        }
      }
    },
    nextRunOf: (id) => nextAt.get(String(id)) ?? null,
    redact,
  };
}
