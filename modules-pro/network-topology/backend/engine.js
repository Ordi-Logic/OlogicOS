import { collectFacts } from './facts.js';
import { correlate } from './correlator.js';
import { summarize } from './graph.js';

/** Reconstruit le graphe (jamais d'exception). Module de visualisation : seul `rebuilt` (info, non persisté) est émis, jamais d'alerte. */
export function createEngine(ctx, store, deps = {}) {
  const collect = deps.collect ?? collectFacts; const correlateFn = deps.correlate ?? correlate;
  let graph = null; let building = null; let lastAt = 0; let cache = new Map(); let failed = []; let cfg = { autoRebuildSec: 60, offlineRetentionDays: 14 };

  async function build({ signal } = {}) {
    if (building) return building;
    building = (async () => {
      try {
        const got = await collect(ctx, { signal, previous: cache });
        cache = got.cache; failed = got.failed;
        const layout = await store.getLayout('global').catch(() => ({}));
        const g = correlateFn(got.facts, { manualNodes: layout.manualNodes, manualEdges: layout.manualEdges });
        g.builtAt = Date.now(); g.failedSources = failed;
        await trackKnown(g).catch((e) => ctx.logger?.warn?.({ code: e.code }, 'topology known nodes'));
        graph = g; lastAt = Date.now();
        await store.saveSnapshot(g).catch(() => {});
        ctx.events.emit('network-topology.rebuilt', { nodes: g.nodes.length, edges: g.edges.length, anomalies: g.anomalies.length }, {});
        return g;
      } finally { building = null; }
    })();
    return building;
  }

  const eligible = (n) => !n.manual && (n.meta?.discovered || n.meta?.wifi || n.role === 'endpoint' || n.role === 'iot');

  /** Mémorise les clients vus et réinjecte ceux absents en `offline` (passif : aucun événement, aucune alerte). */
  async function trackKnown(g) {
    const now = Date.now(); const keys = new Set(g.nodes.map((n) => n.key));
    const edgeOf = (k) => g.edges.find((e) => e.a.node === k || e.b.node === k) ?? null;
    await store.upsertKnown(g.nodes.filter(eligible).map((n) => ({ key: n.key, node: n, edge: edgeOf(n.key), seenAt: now })));
    const days = Number.isFinite(cfg.offlineRetentionDays) ? cfg.offlineRetentionDays : 14;
    const liveIds = new Set(g.nodes.flatMap((n) => [...(n.macs ?? []), ...(n.ips ?? [])]));
    for (const k of await store.listKnown()) {
      if (keys.has(k.key) || !k.node || now - k.lastSeenAt > days * 86_400_000) continue;
      if ([...(k.node.macs ?? []), ...(k.node.ips ?? [])].some((id) => liveIds.has(id))) continue; // déjà représenté (ex. importé en nœud manuel)
      const anchor = k.edge ? (k.edge.a.node === k.key ? k.edge.b.node : k.edge.a.node) : null;
      g.nodes.push({ ...k.node, status: 'offline', level: null, dim: false, meta: { ...k.node.meta, offline: true, lastSeenAt: k.lastSeenAt } });
      if (anchor && keys.has(anchor)) g.edges.push({ ...k.edge, status: 'unknown', rxBps: null, txBps: null, offline: true });
    }
  }

  return {
    cfg, build,
    setConfig(c) { cfg = { ...cfg, ...c }; },
    due() { return !graph || Date.now() - lastAt >= cfg.autoRebuildSec * 1000; },
    async get({ maxAgeMs = 30_000 } = {}) {
      if (!graph) graph = await store.loadSnapshot().catch(() => null);
      if (!graph || Date.now() - (graph.builtAt ?? 0) > maxAgeMs) await build({ signal: undefined }).catch(() => {});
      return graph ?? { nodes: [], edges: [], anomalies: [], sources: [], builtAt: null, failedSources: failed };
    },
    summary: () => summarize(graph ?? { nodes: [], edges: [], anomalies: [] }),
  };
}
