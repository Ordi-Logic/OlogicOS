// Handlers MCP (lecture seule). Sorties bornées, aucun secret ; erreurs = codes.
import { resolveNode, neighbors, tracePath, summarize, dependencies } from './graph.js';

const pick = (ctx) => ctx.engine.get();
const fail = (r) => { throw new Error(r.error + (r.candidates ? `:${r.candidates.join(',')}` : '')); };

export const getSummary = async (_a, ctx) => {
  const g = await pick(ctx);
  return { ...summarize(g), builtAt: g.builtAt, failedSources: g.failedSources ?? [], sources: (g.sources ?? []).map((s) => ({ moduleId: s.moduleId, label: s.label, stale: s.stale })) };
};
export const tracePathTool = async (args, ctx) => {
  const g = await pick(ctx);
  const a = resolveNode(g, args.from); if (!a.node) fail(a);
  let to = null; if (args.to) { const b = resolveNode(g, args.to); if (!b.node) fail(b); to = b.node.key; }
  const p = tracePath(g, a.node.key, to); if (p.error) fail(p);
  return { from: a.node.name, ...p };
};
export const getNodeNeighbors = async (args, ctx) => {
  const g = await pick(ctx);
  const r = resolveNode(g, args.node); if (!r.node) fail(r);
  return { node: { key: r.node.key, name: r.node.name, role: r.node.role, ips: r.node.ips, macs: r.node.macs }, neighbors: neighbors(g, r.node.key) };
};
/** Dépendances amont d'une entité (module/instance et/ou indices nom/IP). Lecture seule, sortie bornée. */
export const getDependencies = async (args, ctx) => {
  const g = await pick(ctx);
  const r = dependencies(g, { moduleId: args.moduleId ?? null, instanceId: args.sourceInstanceId ?? null, hints: args.hints ?? [] });
  if (r.error) throw new Error(r.error);
  return { node: r.node, upstream: r.upstream.slice(0, 16), builtAt: g.builtAt };
};
export { tracePathTool as tracePath };
