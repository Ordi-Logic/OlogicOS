// Handlers MCP : sorties bornées, aucun secret ; erreurs = codes courts.
import { validateMaintenance } from './maintenance.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.statusCode ? String(e.message) : (e.code ?? 'error')); } };
const brief = (i) => ({
  id: i.id, title: i.title?.en ?? i.fingerprint, severity: i.severity, status: i.status, sourceModule: i.sourceModule, sourceInstanceId: i.sourceInstanceId,
  occurrenceCount: i.occurrenceCount, firstSeenAt: i.firstSeenAt, lastSeenAt: i.lastSeenAt, parentIncidentId: i.parentIncidentId ?? null, correlated: i.correlated === true, childCount: i.childCount ?? 0,
  context: i.contextLine ?? null,
});

export const getActive = (args, ctx) => guard(async () => {
  const limit = Math.min(Math.max(Number(args.limit) || 50, 1), 200);
  const list = (await ctx.engine.list({ limit })).filter((i) => i.status !== 'suppressed');
  return { count: list.length, incidents: list.map(brief) };
});

export const acknowledge = (args, ctx) => guard(async () => {
  const r = await ctx.engine.acknowledge(String(args.incidentId), { by: 'mcp', note: args.note });
  return { incidentId: r.id, status: r.status, acknowledgedAt: r.acknowledgedAt };
});

export const createMaintenance = (args, ctx) => guard(async () => {
  const start = new Date(ctx.engine.now()); const end = new Date(start.getTime() + args.durationMinutes * 60_000);
  const target = { moduleId: String(args.targetModule), ...(args.targetInstanceId ? { instanceId: String(args.targetInstanceId) } : {}) };
  const m = { name: `${target.moduleId}${target.instanceId ? `/${target.instanceId}` : ''}`.slice(0, 120), reason: String(args.reason).slice(0, 200), kind: 'once', start: start.toISOString(), end: end.toISOString(), target, createdBy: 'mcp' };
  if (validateMaintenance(m).length) throw new Error('invalid_maintenance');
  const doc = await ctx.engine.createMaintenance(m);
  return { maintenanceId: doc.id, target, start: m.start, end: m.end };
});

export const endMaintenance = (args, ctx) => guard(async () => {
  const r = await ctx.engine.endMaintenance(String(args.maintenanceId));
  if (!r) throw new Error('maintenance_not_found');
  return { maintenanceId: r.id, end: r.end };
});

export const getStats = (args, ctx) => guard(async () => ctx.engine.stats(args.days === 30 ? 30 : 7));

const TIMELINE_LIMIT = 50;
/** Preuves techniques complètes d'un incident (cible, métriques/seuils, erreur brute, topologie, triage IA, chronologie bornée). */
export const getDetails = (args, ctx) => guard(async () => {
  const d = await ctx.engine.detail(String(args.incidentId));
  const dg = d.diagnostics ?? null;
  return {
    id: d.id, title: d.title?.en ?? d.fingerprint, severity: d.severity, status: d.status, sourceModule: d.sourceModule, sourceInstanceId: d.sourceInstanceId,
    sourceInstanceName: d.sourceInstanceName ?? null, occurrenceCount: d.occurrenceCount, firstSeenAt: d.firstSeenAt, lastSeenAt: d.lastSeenAt,
    parentIncidentId: d.parentIncidentId ?? null, correlated: d.correlated === true,
    diagnostics: dg && { partial: dg.partial, capturedAt: dg.capturedAt, summary: dg.summary, target: dg.target, metrics: dg.snapshot.metrics, rawError: dg.snapshot.rawError, topologyContext: dg.snapshot.topologyContext, suggestedActions: dg.suggestedActions, aiTriage: dg.aiTriage },
    timeline: (d.timeline ?? []).slice(-TIMELINE_LIMIT),
  };
});
