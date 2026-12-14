// Handlers MCP : sorties bornées, aucun secret ; erreurs = codes courts.
import { validateMaintenance } from './maintenance.js';

const guard = async (fn) => { try { return await fn(); } catch (e) { throw new Error(e.statusCode ? String(e.message) : (e.code ?? 'error')); } };
const brief = (i) => ({
  id: i.id, title: i.title?.en ?? i.fingerprint, severity: i.severity, status: i.status, sourceModule: i.sourceModule, sourceInstanceId: i.sourceInstanceId,
  occurrenceCount: i.occurrenceCount, firstSeenAt: i.firstSeenAt, lastSeenAt: i.lastSeenAt, parentIncidentId: i.parentIncidentId ?? null, correlated: i.correlated === true, childCount: i.childCount ?? 0,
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

export const getStats = (args, ctx) => guard(async () => ctx.engine.stats(args.days === 30 ? 30 : 7));
