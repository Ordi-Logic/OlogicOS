// Handlers MCP (lecture seule). Sorties bornées, aucun secret ; erreurs = codes.
import { resolveNode, neighbors, tracePath, summarize } from './graph.js';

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
export { tracePathTool as tracePath };
