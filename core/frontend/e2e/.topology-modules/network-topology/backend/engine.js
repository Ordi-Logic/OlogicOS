import { collectFacts } from './facts.js';
import { correlate } from './correlator.js';
import { summarize } from './graph.js';

/** Reconstruit le graphe (jamais d'exception), détecte les transitions et émet les événements. */
export function createEngine(ctx, store) {
  let graph = null; let building = null; let lastAt = 0; let cache = new Map(); let failed = []; let cfg = { autoRebuildSec: 60 };

  async function build({ signal } = {}) {
    if (building) return building;
    building = (async () => {
      try {
        const got = await collectFacts(ctx, { signal, previous: cache });
        cache = got.cache; failed = got.failed;
        const layout = await store.getLayout('global').catch(() => ({}));
        const g = correlate(got.facts, { manualNodes: layout.manualNodes, manualEdges: layout.manualEdges });
        g.builtAt = Date.now(); g.failedSources = failed;
        graph = g; lastAt = Date.now();
        await store.saveSnapshot(g).catch(() => {});
        await transitions(g).catch((e) => ctx.logger?.warn?.({ code: e.code }, 'topology transitions'));
        ctx.events.emit('network-topology.rebuilt', { nodes: g.nodes.length, edges: g.edges.length, anomalies: g.anomalies.length }, {});
        return g;
      } finally { building = null; }
    })();
    return building;
  }

  async function transitions(g) {
    const prev = await store.getState();
    const nodes = Object.fromEntries(g.nodes.map((n) => [n.key, { name: n.name, status: n.status }]));
    const edges = Object.fromEntries(g.edges.map((e) => [e.id, { status: e.status, a: e.a.node, b: e.b.node }]));
    if (prev.nodes && prev.edges) { // 1er build = amorçage sans alerte
      for (const [k, n] of Object.entries(nodes)) if (!prev.nodes[k]) ctx.events.emit('network-topology.node-appeared', { node: k, name: n.name }, { severity: 'warning', persist: true });
      for (const [k, n] of Object.entries(prev.nodes)) if (!nodes[k]) ctx.events.emit('network-topology.node-lost', { node: k, name: n.name }, { severity: 'warning', persist: true });
      for (const [id, e] of Object.entries(edges)) {
        const p = prev.edges[id]; if (!p) continue;
        if (p.status !== 'down' && e.status === 'down') ctx.events.emit('network-topology.link-down', { edge: id, a: nodes[e.a]?.name, b: nodes[e.b]?.name }, { severity: 'warning', persist: true });
        if (p.status === 'down' && e.status !== 'down') ctx.events.emit('network-topology.link-recovered', { edge: id, a: nodes[e.a]?.name, b: nodes[e.b]?.name }, { severity: 'info' });
      }
      const seen = new Set(prev.anomalies ?? []);
      for (const a of g.anomalies) { const id = `${a.code}:${a.node ?? a.edge ?? a.ip}`; if (!seen.has(id) && a.severity === 'warning' && a.code !== 'link-down') ctx.events.emit('network-topology.anomaly', { code: a.code, ref: a.node ?? a.edge ?? a.ip ?? null }, { severity: 'warning', persist: true }); }
    }
    await store.saveState({ nodes, edges, anomalies: g.anomalies.map((a) => `${a.code}:${a.node ?? a.edge ?? a.ip}`) });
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
