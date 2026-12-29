// Moteur d'incidents : ingestion du bus (déduplication par fingerprint), auto-résolution, corrélation, maintenance,
// escalade temporelle persistée. Toutes les mutations d'incident passent par `serial` (file unique) : pas de course.
import { classify, fingerprintOf, titleOf, hintsOf, SEVERITY_RANK } from './classify.js';
import { createTopologyClient, pickParent, PROBE_TIMEOUT_MS } from './correlate.js';
import { findActive as findMaintenance, activeWindow, nextStart } from './maintenance.js';
import { pickPolicy, nextStep, sendStep } from './escalation.js';
import { pushTimeline, toPublic } from './store.js';
import { normalizePayload } from './normalize.js';
import { createGatekeeper } from './gatekeeper.js';
import { buildDiagnostics, contextLineOf, createTriage, withTimeout } from './forensics.js';

const httpError = (statusCode, error) => Object.assign(new Error(error), { statusCode });
const SNOOZE_MIN = new Set([60, 240, 1440]);
const ISLIVE = (s) => s === 'open' || s === 'acknowledged' || s === 'suppressed';
const maxSeverity = (a, b) => ((SEVERITY_RANK[a] ?? 0) >= (SEVERITY_RANK[b] ?? 0) ? a : b);
const bound = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);

export function createEngine(ctx, store, { now = () => Date.now() } = {}) {
  const cfg = { correlationWindowSec: 60, staleResolveMin: 60, retentionDays: 90, graceSec: 15, aiTriageEnabled: true };
  const topo = createTopologyClient(ctx);
  let queue = Promise.resolve();
  let triage = null;
  let unsub = null; let lastPurge = 0; let catalog = { at: 0, recovery: new Set(), labels: new Map() };
  const serial = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };
  const log = (e, msg) => ctx.logger?.warn?.({ code: e?.code ?? 'ERR' }, msg);
  const emit = (type, payload, severity = 'info', persist = true) => { try { ctx.events.emit(type, payload, { severity, persist }); } catch (e) { log(e, 'incident-center emit'); } };
  const actorOf = (a) => bound(a ?? 'system', 120) || 'system';
  const at = () => new Date(now());
  triage = createTriage(ctx, { store, serial, topo, now, log, isEnabled: () => cfg.aiTriageEnabled !== false });
  const gate = createGatekeeper(ctx, store, { now, log });

  /** Les événements de rétablissement déclarés au catalogue : `module|stem`. Sert à repérer les alertes sans rétablissement. */
  function hasRecovery(moduleId, ruleKey) {
    if (!refreshCatalog()) return true;
    return catalog.recovery.has(`${moduleId}|${ruleKey}`);
  }
  const labelOf = (type) => (refreshCatalog() ? catalog.labels.get(type) ?? null : null);

  /** Recharge le catalogue (60 s) ; false s'il est indisponible. */
  function refreshCatalog() {
    if (now() - catalog.at > 60_000) {
      catalog = { at: now(), recovery: new Set(), labels: new Map() };
      try {
        for (const e of ctx.catalog?.listEvents?.() ?? []) {
          if (e.label) catalog.labels.set(e.type, e.label);
          const c = classify({ type: e.type, severity: 'info', payload: {} });
          if (c.kind === 'recovery') catalog.recovery.add(`${e.moduleId ?? 'core'}|${c.ruleKey}`);
        }
      } catch { /* catalogue indisponible : on suppose un rétablissement */ catalog.at = 0; return false; }
    }
    return true;
  }

  /** Planifie le premier palier applicable (base = maintenant) ; `grace` laisse le temps à la corrélation. */
  function schedule(inc, policies, { grace = false, base = null } = {}) {
    inc.escalationBase = base ? new Date(base) : inc.firstSeenAt;
    const policy = pickPolicy(policies, inc);
    inc.policyId = policy?._id ?? null; inc.stepIndex = 0; inc.nextStepAt = null;
    const n = policy ? nextStep(policy, inc, 0) : null;
    if (n) inc.nextStepAt = new Date(n.at + (grace && n.step.afterMin === 0 ? cfg.graceSec * 1000 : 0));
  }

  // ── Ingestion ──────────────────────────────────────────────────────────────────────────────────────────
  async function ingestAlert(ev, c, { confirmedCount = 0, bypassGate = false } = {}) {
    const moduleId = String(ev.type.split('.')[0]);
    const instanceId = ev.instanceId ? String(ev.instanceId) : '-';
    const fp = fingerprintOf(moduleId, instanceId, c.ruleKey, c.entityId);
    const t = at();
    const existing = await store.findActiveByFingerprint(fp);
    if (existing) {
      existing.occurrenceCount += 1; existing.lastSeenAt = t;
      const raised = maxSeverity(existing.severity, c.severity);
      if (raised !== existing.severity) { pushTimeline(existing, { type: 'severity', from: existing.severity, to: raised }); existing.severity = raised; }
      if (existing.occurrenceCount <= 3 || existing.occurrenceCount % 10 === 0) pushTimeline(existing, { type: 'occurrence', count: existing.occurrenceCount });
      await store.saveIncident(existing);
      return;
    }
    // Politique d'alerte de l'instance (désactivation, cooldown, sévérité, anti-battement) : seulement pour un NOUVEL incident.
    if (!bypassGate) {
      const verdict = await gate.admit(ev, c);
      if (verdict.action !== 'pass') return;
      c = verdict.c;
    }
    const instanceName = instanceId === '-' ? null : await withTimeout(topo.instanceName(moduleId, instanceId));
    const std = normalizePayload(ev.payload);
    const inc = {
      _id: store.newId(), fingerprint: fp, active: true, eventType: ev.type, ruleKey: c.ruleKey,
      title: titleOf(ev.type, c.entityId, instanceName, std.title, labelOf(ev.type), std.entity?.name), description: std.summary ?? '',
      sourceModule: moduleId, sourceInstanceId: instanceId, sourceInstanceName: instanceName, sourceEntityId: c.entityId, sourceHints: hintsOf(ev.payload),
      severity: c.severity, status: 'open', occurrenceCount: 1, firstSeenAt: t, lastSeenAt: t,
      acknowledgedAt: null, acknowledgedBy: null, resolvedAt: null, parentIncidentId: null, correlated: false,
      noRecovery: !hasRecovery(moduleId, c.ruleKey), suppressedBy: null, suppressedUntil: null, upstreamKnown: false,
      policyId: null, stepIndex: 0, nextStepAt: null, escalationBase: t, notifiedCount: 0, timeline: [],
    };
    pushTimeline(inc, { type: 'created', eventType: ev.type, severity: c.severity });
    if (confirmedCount > 1) pushTimeline(inc, { type: 'confirmed', count: confirmedCount });
    const policies = await store.listPolicies();
    let upstream = [];
    const maint = findMaintenance(await store.listMaintenances(), { moduleId, instanceId, entityId: c.entityId }, now());
    if (maint) {
      inc.status = 'suppressed'; inc.suppressedBy = { maintenanceId: maint._id, name: maint.name };
      pushTimeline(inc, { type: 'maintenance', maintenanceId: maint._id, name: maint.name });
    } else if (+new Date(ev.transientUntil ?? 0) > now()) {
      // Redémarrage / mise à jour en cours : en sourdine ; rouvert (et escaladé) par `reconcile` si la panne persiste.
      inc.status = 'suppressed'; inc.suppressedUntil = new Date(ev.transientUntil); inc.transient = true;
      pushTimeline(inc, { type: 'transient' });
    } else {
      upstream = await withTimeout(topo.upstream({ moduleId, instanceId, hints: inc.sourceHints }), PROBE_TIMEOUT_MS, []);
      inc.upstreamKnown = upstream.length > 0;
      const parent = pickParent(inc, upstream, await store.listActive(), { windowSec: cfg.correlationWindowSec });
      if (parent) attach(inc, parent);
      else schedule(inc, policies, { grace: inc.upstreamKnown });
    }
    try { inc.diagnostics = buildDiagnostics({ ev, c, inc, upstream, now: now() }); } catch (err) { log(err, 'incident-center forensics'); inc.diagnostics = null; }
    await store.saveIncident(inc);
    if (inc.diagnostics && !inc.correlated && inc.status === 'open') void triage.request(inc._id); // asynchrone : jamais attendu
    emit('incident-center.opened', { incidentId: inc._id, severity: inc.severity, sourceModule: moduleId, status: inc.status, correlated: inc.correlated }, 'info');
  }

  function attach(inc, parent) {
    inc.parentIncidentId = parent._id ?? parent.id; inc.correlated = true; inc.nextStepAt = null; inc.policyId = null;
    pushTimeline(inc, { type: 'correlated', parentIncidentId: inc.parentIncidentId });
  }

  async function ingestRecovery(ev, c) {
    const moduleId = String(ev.type.split('.')[0]);
    const instanceId = ev.instanceId ? String(ev.instanceId) : '-';
    const live = (await store.listActive()).filter((i) => i.sourceModule === moduleId && i.sourceInstanceId === instanceId && i.ruleKey === c.ruleKey
      && (c.entityId === '-' || i.sourceEntityId === c.entityId || i.sourceEntityId === '-'));
    // Rétablissement sans entité : résout toutes les entités de la règle (rétablissement d'instance).
    for (const inc of live) await closeIncident(inc, { how: 'auto_resolved', by: 'system' });
    // Auto-reset anti-battement : un cycle sain remet à zéro les observations de la règle (aucun incident n'est créé).
    await gate.reset({ moduleId, instanceId, ruleKey: c.ruleKey, entityId: c.entityId });
  }

  /** Confirme les observations arrivées à échéance : l'incident officiel est créé « après N détections consécutives ». */
  async function confirmDue() {
    for (const p of await gate.due()) {
      await gate.confirmed(p);
      await ingestAlert({ ...p.ev, moduleId: p.moduleId, instanceId: p.instanceId === '-' ? null : p.instanceId }, p.c, { confirmedCount: p.required, bypassGate: true });
    }
  }

  async function closeIncident(inc, { how, by }) {
    const t = at();
    inc.status = 'resolved'; inc.active = false; inc.resolvedAt = t; inc.resolvedBy = by; inc.nextStepAt = null; inc.correlated = false;
    pushTimeline(inc, { type: 'resolved', how, by });
    const notify = inc.notifiedCount > 0 && inc.policyId;
    await store.saveIncident(inc);
    emit('incident-center.resolved', { incidentId: inc._id, how, sourceModule: inc.sourceModule }, 'info');
    if (notify) {
      const policy = await store.getPolicy(inc.policyId);
      const step = policy?.notifyOnResolve ? policy.steps[Math.max(0, Math.min(inc.stepIndex, policy.steps.length) - 1)] : null;
      if (step) {
        const res = await sendStep(ctx, step, inc, policy, { resolved: true });
        pushTimeline(inc, { type: 'notified', resolvedNotice: true, channel: step.channel, integrationId: step.integrationId, ok: res?.ok === true, code: res?.code ?? null });
        await store.saveIncident(inc);
      }
    }
  }

  function handleEvent(ev) {
    // Instance supprimée : ses observations anti-battement n'ont plus de sens.
    if (ev?.type === 'core.instance.removed') { if (ev.payload?.instanceId) void api.purgeInstance(String(ev.payload.instanceId)).catch((e) => log(e, 'incident-center purge')); return; }
    let c;
    try { c = classify(ev); } catch { return; }
    if (c.kind === 'ignore') return;
    serial(() => (c.kind === 'alert' ? ingestAlert(ev, c) : ingestRecovery(ev, c))).catch((e) => log(e, 'incident-center ingest'));
  }

  // ── Actions opérateur ──────────────────────────────────────────────────────────────────────────────────
  async function mutate(id, fn) {
    return serial(async () => {
      const inc = await store.getIncident(id);
      if (!inc) throw httpError(404, 'incident_not_found');
      if (!inc.active) throw httpError(409, 'incident_not_active');
      await fn(inc);
      await store.saveIncident(inc);
      return toPublic(inc);
    });
  }
  const noteOf = (n) => bound(n, 500);

  const api = {
    cfg,
    now: () => now(),
    setConfig(c = {}) {
      for (const k of ['correlationWindowSec', 'staleResolveMin', 'retentionDays']) if (Number.isFinite(c[k])) cfg[k] = c[k];
      cfg.aiTriageEnabled = c.aiTriageEnabled !== false; // absent ⇒ activé (rétrocompatible)
    },
    async start() {
      await store.ensureIndexes();
      unsub = ctx.events.onAny(handleEvent);
    },
    stop() { unsub?.(); unsub = null; },
    handleEvent,
    /** Anomalies en observation (pré-alertes anti-battement) : jamais d'incident ni d'escalade. */
    observing: () => gate.observing(),
    gateStats: () => ({ ...gate.stats }),
    purgeInstance: (id) => serial(() => gate.purgeInstance(id)),
    /** Pour les tests : attend la fin des mutations en file. */
    idle: () => queue.then(() => {}),

    acknowledge: (id, { by, note } = {}) => mutate(id, (inc) => {
      if (inc.status === 'acknowledged') return;
      inc.status = 'acknowledged'; inc.acknowledgedAt = at(); inc.acknowledgedBy = actorOf(by); inc.nextStepAt = null; inc.suppressedBy = null; inc.suppressedUntil = null;
      pushTimeline(inc, { type: 'acknowledged', by: actorOf(by), ...(noteOf(note) ? { note: noteOf(note) } : {}) });
      emit('incident-center.updated', { incidentId: inc._id, status: 'acknowledged' });
    }),
    addNote: (id, { by, note }) => mutate(id, (inc) => {
      const text = noteOf(note); if (!text) throw httpError(400, 'invalid_request');
      pushTimeline(inc, { type: 'note', by: actorOf(by), note: text });
    }),
    snooze: (id, { by, minutes }) => mutate(id, (inc) => {
      if (!SNOOZE_MIN.has(minutes)) throw httpError(400, 'invalid_request');
      inc.status = 'suppressed'; inc.suppressedUntil = new Date(now() + minutes * 60_000); inc.suppressedBy = null; inc.nextStepAt = null;
      pushTimeline(inc, { type: 'snoozed', by: actorOf(by), minutes });
      emit('incident-center.updated', { incidentId: inc._id, status: 'suppressed' });
    }),
    resolve: (id, { by, note } = {}) => serial(async () => {
      const inc = await store.getIncident(id);
      if (!inc) throw httpError(404, 'incident_not_found');
      if (!inc.active) throw httpError(409, 'incident_not_active');
      if (noteOf(note)) pushTimeline(inc, { type: 'note', by: actorOf(by), note: noteOf(note) });
      await closeIncident(inc, { how: 'manual', by: actorOf(by) });
      return toPublic(inc);
    }),

    /** Relance manuelle du pré-diagnostic IA (opérateur). */
    async retriage(id) {
      const inc = await store.getIncident(id);
      if (!inc) throw httpError(404, 'incident_not_found');
      if (!inc.active) throw httpError(409, 'incident_not_active');
      if (!inc.diagnostics) throw httpError(409, 'no_diagnostics');
      if (!cfg.aiTriageEnabled) throw httpError(409, 'ai_triage_disabled');
      if (!triage.available()) throw httpError(409, 'copilot_unavailable');
      void triage.request(id, { force: true });
      return { ok: true };
    },
    /** Pour les tests : attend la fin du triage en cours. */
    triageIdle: () => triage.request('__none__'),

    // ── Maintenance ──
    createMaintenance: (m) => serial(async () => {
      const doc = { ...m, _id: m._id ?? store.newId(), enabled: m.enabled !== false, createdAt: at() };
      await store.saveMaintenance(doc);
      await reconcile();
      emit('incident-center.maintenance', { maintenanceId: doc._id, kind: doc.kind, target: doc.target ?? {} }, 'info');
      return toPublic(doc);
    }),
    /** Clôt maintenant une fenêtre ponctuelle ouverte par un outil (jamais celle d'une personne). */
    endMaintenance: (id) => serial(async () => {
      const m = await store.getMaintenance(id);
      if (!m || m.kind !== 'once' || m.createdBy !== 'mcp') return null;
      const end = at();
      await store.saveMaintenance({ ...m, end: new Date(end).toISOString() });
      await reconcile();
      return { id: m._id, end: new Date(end).toISOString() };
    }),
    maintenanceState(m) {
      const w = activeWindow(m, now());
      return w ? 'active' : nextStart(m, now()) ? 'scheduled' : m.enabled === false ? 'disabled' : 'ended';
    },

    // ── Lecture ──
    async list({ severity, module, status, correlated, limit = 200 } = {}) {
      const all = await store.listActive();
      const kids = new Map();
      for (const i of all) if (i.parentIncidentId) kids.set(i.parentIncidentId, (kids.get(i.parentIncidentId) ?? 0) + 1);
      return all
        .filter((i) => (!severity || i.severity === severity) && (!module || i.sourceModule === module) && (!status || i.status === status)
          && (correlated == null || (i.correlated === true) === correlated))
        .sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]) || (+new Date(a.firstSeenAt) - +new Date(b.firstSeenAt)))
        .slice(0, limit)
        .map((i) => { const { timeline, diagnostics, ...rest } = toPublic(i); return { ...rest, contextLine: contextLineOf(i), childCount: kids.get(i._id) ?? 0, escalating: i.status === 'open' && !i.correlated && i.nextStepAt != null }; });
    },
    async detail(id) {
      const inc = await store.getIncident(id);
      if (!inc) throw httpError(404, 'incident_not_found');
      const kids = await store.childrenOf(id);
      const children = kids.map((c) => { const { timeline, diagnostics, ...r } = toPublic(c); return { ...r, contextLine: contextLineOf(c) }; });
      const pub = toPublic(inc);
      if (pub.diagnostics) {
        const parent = inc.parentIncidentId ? await store.getIncident(inc.parentIncidentId) : null;
        pub.diagnostics.snapshot.topologyContext.impacted = kids.filter((k) => k.active).slice(0, 20).map((k) => ({ incidentId: k._id, name: k.diagnostics?.target?.entityName ?? k.sourceEntityId, moduleId: k.sourceModule, instanceId: k.sourceInstanceId, entityType: k.diagnostics?.target?.entityType ?? null, severity: k.severity }));
        if (parent && !pub.diagnostics.snapshot.topologyContext.parent) pub.diagnostics.snapshot.topologyContext.parent = { name: parent.diagnostics?.target?.entityName ?? parent.sourceEntityId, ips: [], status: null, moduleId: parent.sourceModule, instanceId: parent.sourceInstanceId, incidentId: parent._id };
      }
      return { ...pub, children, copilotAvailable: triage.available(), escalating: inc.status === 'open' && !inc.correlated && inc.nextStepAt != null };
    },
    async summary() {
      const all = await store.listActive();
      const shown = all.filter((i) => i.status !== 'suppressed');
      const count = (sev) => shown.filter((i) => i.severity === sev).length;
      const open = all.filter((i) => i.status === 'open')
        .sort((a, b) => (a.correlated - b.correlated) || (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]) || (+new Date(b.lastSeenAt) - +new Date(a.lastSeenAt)));
      const stats = await api.stats(30);
      return {
        critical: count('critical'), warning: count('warning'), info: count('info'),
        suppressed: all.filter((i) => i.status === 'suppressed').length, unacknowledged: open.length, correlated: all.filter((i) => i.correlated).length,
        observing: (await gate.observing()).length,
        activeMaintenances: (await store.listMaintenances()).filter((m) => activeWindow(m, now())).length, mttrMs: stats.mttrMs,
        top: open.slice(0, 4).map((i) => ({ contextLine: contextLineOf(i), id: i._id, title: i.title, severity: i.severity, occurrenceCount: i.occurrenceCount, correlated: i.correlated, escalating: !i.correlated && i.nextStepAt != null, sourceModule: i.sourceModule, firstSeenAt: i.firstSeenAt })),
      };
    },
    async stats(days = 7) {
      const since = new Date(now() - days * 86_400_000);
      const resolved = await store.listResolved({ since, limit: 5000 });
      const active = (await store.listActive()).filter((i) => +new Date(i.firstSeenAt) >= +since);
      const all = [...resolved, ...active];
      const durations = resolved.map((i) => +new Date(i.resolvedAt) - +new Date(i.firstSeenAt)).filter((d) => d >= 0);
      const bySeverity = { critical: 0, warning: 0, info: 0 };
      const bySource = new Map(); const noisy = new Map();
      for (const i of all) {
        bySeverity[i.severity] = (bySeverity[i.severity] ?? 0) + 1;
        bySource.set(i.sourceModule, (bySource.get(i.sourceModule) ?? 0) + 1);
        const n = noisy.get(i.fingerprint) ?? { fingerprint: i.fingerprint, title: i.title, sourceModule: i.sourceModule, occurrences: 0 };
        n.occurrences += i.occurrenceCount; noisy.set(i.fingerprint, n);
      }
      return {
        days, total: all.length, resolved: resolved.length, active: active.length, bySeverity,
        mttrMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
        topSources: [...bySource].map(([sourceModule, count]) => ({ sourceModule, count })).sort((a, b) => b.count - a.count).slice(0, 5),
        noisy: [...noisy.values()].sort((a, b) => b.occurrences - a.occurrences).slice(0, 5),
      };
    },
  };

  // ── Tick : maintenance, corrélation tardive, expiration, escalade ─────────────────────────────────────
  async function reconcile() {
    const t = now();
    const [active, maints, policies] = await Promise.all([store.listActive(), store.listMaintenances(), store.listPolicies()]);
    const byId = new Map(active.map((i) => [i._id, i]));
    for (const inc of active) {
      let dirty = false;
      const key = { moduleId: inc.sourceModule, instanceId: inc.sourceInstanceId, entityId: inc.sourceEntityId };
      if (inc.status === 'open') {
        const m = findMaintenance(maints, key, t);
        if (m) { inc.status = 'suppressed'; inc.suppressedBy = { maintenanceId: m._id, name: m.name }; inc.nextStepAt = null; pushTimeline(inc, { type: 'maintenance', maintenanceId: m._id, name: m.name }); dirty = true; }
      } else if (inc.status === 'suppressed') {
        const stillMaint = inc.suppressedBy && findMaintenance(maints, key, t);
        const snoozed = inc.suppressedUntil && +new Date(inc.suppressedUntil) > t;
        if (!stillMaint && !snoozed) {
          const reason = inc.suppressedBy ? 'maintenance_ended' : inc.transient ? 'restart_ended' : 'snooze_ended';
          inc.transient = false;
          inc.status = 'open'; inc.suppressedBy = null; inc.suppressedUntil = null;
          pushTimeline(inc, { type: 'reopened', reason });
          if (!inc.correlated) schedule(inc, policies, { base: t });
          dirty = true;
        }
      }
      // Parent résolu : l'enfant redevient autonome et reprend l'escalade.
      if (inc.correlated && inc.status === 'open' && !byId.has(inc.parentIncidentId)) {
        inc.correlated = false; pushTimeline(inc, { type: 'parent_resolved', parentIncidentId: inc.parentIncidentId });
        schedule(inc, policies, { base: t }); dirty = true;
      }
      // Corrélation tardive : enfant reçu avant son parent.
      if (inc.status === 'open' && !inc.correlated && inc.upstreamKnown && !inc.notifiedCount && t - +new Date(inc.firstSeenAt) < (cfg.correlationWindowSec + cfg.graceSec) * 1000) {
        const parent = pickParent(inc, await withTimeout(topo.upstream({ moduleId: inc.sourceModule, instanceId: inc.sourceInstanceId, hints: inc.sourceHints }), PROBE_TIMEOUT_MS, []), active, { windowSec: cfg.correlationWindowSec });
        if (parent) { attach(inc, parent); dirty = true; }
      }
      // Alerte sans rétablissement connu : résolue si plus revue depuis staleResolveMin.
      // Les critiques sans rétablissement connu ne sont jamais expirés (une panne persistante ne doit pas disparaître seule).
      if (inc.noRecovery && inc.severity !== 'critical' && inc.status !== 'suppressed' && t -+new Date(inc.lastSeenAt) > cfg.staleResolveMin * 60_000) {
        await closeIncident(inc, { how: 'auto_expired', by: 'system' }); continue;
      }
      if (dirty) await store.saveIncident(inc);
    }
    if (t - lastPurge > 3_600_000) {
      lastPurge = t;
      await store.purgeResolved(new Date(t - cfg.retentionDays * 86_400_000)).catch(() => {});
    }
  }

  /** Revendique le palier échu (persisté AVANT l'envoi : jamais d'envoi en double), retourne ce qu'il faut envoyer. */
  async function claimDue(inc, policies) {
    return serial(async () => {
      const fresh = await store.getIncident(inc._id);
      if (!fresh?.active || fresh.status !== 'open' || fresh.correlated || !fresh.nextStepAt || +new Date(fresh.nextStepAt) > now()) return null;
      const policy = policies.find((p) => p._id === fresh.policyId);
      if (!policy || policy.enabled === false) { fresh.nextStepAt = null; await store.saveIncident(fresh); return null; }
      const idx = fresh.stepIndex; const step = policy.steps[idx];
      if (!step) { fresh.nextStepAt = null; await store.saveIncident(fresh); return null; }
      const n = nextStep(policy, fresh, idx + 1);
      fresh.stepIndex = n ? n.index : policy.steps.length; fresh.nextStepAt = n ? new Date(n.at) : null; fresh.notifiedCount += 1;
      await store.saveIncident(fresh);
      return { inc: fresh, policy, step, idx };
    });
  }

  async function escalate() {
    const policies = await store.listPolicies();
    const due = (await store.listActive()).filter((i) => i.status === 'open' && !i.correlated && i.nextStepAt && +new Date(i.nextStepAt) <= now());
    for (const d of due) {
      const claim = await claimDue(d, policies);
      if (!claim) continue;
      const res = await sendStep(ctx, claim.step, claim.inc, claim.policy);
      await serial(async () => {
        const cur = await store.getIncident(claim.inc._id);
        if (!cur) return;
        pushTimeline(cur, { type: claim.idx === 0 ? 'notified' : 'escalated', step: claim.idx, afterMin: claim.step.afterMin, channel: claim.step.channel, integrationId: claim.step.integrationId, ok: res?.ok === true, code: res?.code ?? null });
        await store.saveIncident(cur);
      });
      if (claim.idx > 0) emit('incident-center.escalated', { incidentId: claim.inc._id, step: claim.idx, ok: res?.ok === true }, 'warning');
    }
  }

  api.tick = async () => {
    await serial(reconcile);
    await serial(confirmDue);
    await escalate();
  };
  return api;
}
