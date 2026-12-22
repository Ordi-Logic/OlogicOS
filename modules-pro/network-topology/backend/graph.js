// Requêtes sur un graphe corrélé : résolution de nœud, voisins, chemin, résumé, filtre VLAN. Pur.
const CONF_COST = { high: 1, medium: 2, low: 4 };

export function resolveNode(graph, q) {
  const s = String(q ?? '').trim().toLowerCase();
  if (!s) return { error: 'NODE_NOT_FOUND' };
  const mac = s.replace(/[^0-9a-f]/g, '');
  const exact = graph.nodes.filter((n) => n.key.toLowerCase() === s || n.name.toLowerCase() === s || n.ips.includes(s) || (mac.length === 12 && n.macs.includes(mac.match(/../g).join(':'))));
  if (exact.length === 1) return { node: exact[0] };
  if (exact.length > 1) return { error: 'AMBIGUOUS', candidates: exact.slice(0, 5).map((n) => n.key) };
  const part = graph.nodes.filter((n) => n.name.toLowerCase().includes(s) || n.ips.some((i) => i.startsWith(s)));
  if (part.length === 1) return { node: part[0] };
  return part.length ? { error: 'AMBIGUOUS', candidates: part.slice(0, 5).map((n) => n.key) } : { error: 'NODE_NOT_FOUND' };
}

const adjacency = (graph) => {
  const m = new Map(graph.nodes.map((n) => [n.key, []]));
  for (const e of graph.edges) { m.get(e.a.node)?.push({ to: e.b.node, e, local: e.a.port, remote: e.b.port }); m.get(e.b.node)?.push({ to: e.a.node, e, local: e.b.port, remote: e.a.port }); }
  return m;
};

export function neighbors(graph, key) {
  const node = graph.nodes.find((n) => n.key === key); if (!node) return null;
  const byKey = new Map(graph.nodes.map((n) => [n.key, n]));
  return (adjacency(graph).get(key) ?? []).map(({ to, e, local, remote }) => ({ node: to, name: byKey.get(to).name, role: byKey.get(to).role, localPort: local, remotePort: remote, kind: e.kind, status: e.status, bandwidth: e.bandwidth ?? null, vlans: e.vlans, poeW: e.poeW, confidence: e.confidence }));
}

/** Dijkstra pondéré par la confiance du lien ; `to` absent ⇒ première passerelle atteignable. */
export function tracePath(graph, fromKey, toKey) {
  const adj = adjacency(graph); const byKey = new Map(graph.nodes.map((n) => [n.key, n]));
  const targets = toKey ? new Set([toKey]) : new Set(graph.nodes.filter((n) => n.role === 'gateway').map((n) => n.key));
  if (!targets.size) return { error: 'NO_PATH' };
  const dist = new Map([[fromKey, 0]]); const prev = new Map(); const done = new Set();
  let reached = null;
  while (true) {
    let cur = null; for (const [k, d] of dist) if (!done.has(k) && (cur == null || d < dist.get(cur))) cur = k;
    if (cur == null) return { error: 'NO_PATH' };
    if (targets.has(cur)) { reached = cur; break; }
    done.add(cur);
    for (const { to, e, local, remote } of adj.get(cur) ?? []) { const nd = dist.get(cur) + (CONF_COST[e.confidence] ?? 4) + (e.status === 'down' ? 100 : 0); if (nd < (dist.get(to) ?? Infinity)) { dist.set(to, nd); prev.set(to, { from: cur, e, local, remote }); } }
  }
  const hops = [];
  const chain = []; for (let c = reached; c != null; c = prev.get(c)?.from) { chain.unshift(c); if (c === fromKey) break; }
  chain.forEach((nk, i) => {
    const n = byKey.get(nk); const inc = i > 0 ? prev.get(nk) : null; const out = i < chain.length - 1 ? prev.get(chain[i + 1]) : null;
    hops.push({ node: nk, name: n.name, role: n.role, ips: n.ips, inPort: inc?.remote ?? null, outPort: out?.local ?? null, via: out?.e.kind ?? inc?.e.kind ?? null, vlans: out?.e.vlans ?? inc?.e.vlans ?? [], status: out?.e.status ?? inc?.e.status ?? n.status });
  });
  return { hops, hopCount: hops.length - 1, down: hops.some((h) => h.status === 'down') };
}

/**
 * Dépendances amont d'une entité (consommé par les modules de corrélation d'alertes) : chaîne hyperviseur (`parent`)
 * puis chemin réseau jusqu'à la passerelle. Résolution : indices exacts (nom/IP/clé) d'abord, sinon source (module, instance)
 * en préférant les nœuds physiques les plus proches de la passerelle. Pur.
 */
export function dependencies(graph, { moduleId = null, instanceId = null, hints = [] } = {}) {
  const byKey = new Map(graph.nodes.map((n) => [n.key, n]));
  const low = (v) => String(v ?? '').trim().toLowerCase();
  let node = null;
  for (const h of hints.map(low).filter(Boolean)) {
    const m = graph.nodes.filter((n) => n.key.toLowerCase() === h || n.name.toLowerCase() === h || n.ips.includes(h));
    if (m.length === 1) { node = m[0]; break; }
  }
  if (!node && moduleId) {
    const c = graph.nodes.filter((n) => n.sources.some((s) => s.moduleId === moduleId && (instanceId == null || String(s.instanceId) === String(instanceId))));
    const phys = c.filter((n) => n.role !== 'vm' && n.role !== 'lxc');
    node = (phys.length ? phys : c).sort((a, b) => (a.level ?? 99) - (b.level ?? 99))[0] ?? null;
  }
  if (!node) return { error: 'NODE_NOT_FOUND' };
  const chain = []; const seen = new Set([node.key]);
  const push = (n) => { if (n && !seen.has(n.key)) { seen.add(n.key); chain.push(n); } };
  for (let p = byKey.get(node.parent); p && chain.length < 16; p = byKey.get(p.parent)) push(p);
  const path = tracePath(graph, node.key, null);
  for (const h of path.hops ?? []) push(byKey.get(h.node));
  const view = (n) => ({ key: n.key, name: n.name, role: n.role, status: n.status, ips: n.ips.slice(0, 4), sources: n.sources.map((s) => ({ moduleId: s.moduleId, instanceId: s.instanceId })) });
  return { node: view(node), upstream: chain.map(view) };
}

export function summarize(graph) {
  const live = graph.nodes.filter((n) => !n.meta?.offline); const liveEdges = graph.edges.filter((e) => !e.offline);
  const roles = {}; for (const n of live) roles[n.role] = (roles[n.role] ?? 0) + 1;
  const links = { total: liveEdges.length, up: 0, degraded: 0, down: 0 }; let poeW = 0;
  for (const e of liveEdges) { links[e.status] = (links[e.status] ?? 0) + 1; poeW += e.poeW ?? 0; }
  return { nodes: live.length, offline: graph.nodes.length - live.length, roles, links, poeTotalW: Math.round(poeW * 10) / 10, anomalies: graph.anomalies.slice(0, 50), anomalyCount: graph.anomalies.length };
}

/** Filtre de calques + VLAN ; ne supprime rien pour le VLAN (marque `dim`), retire les rôles masqués. */
export const INFRA_HIDDEN_ROLES = ['endpoint', 'iot', 'vm', 'lxc'];
export function filterGraph(graph, { hideRoles = [], vlan = null, hideWifi = false, hideOffline = false, infraOnly = false } = {}) {
  const hide = new Set([...hideRoles, ...(infraOnly ? INFRA_HIDDEN_ROLES : [])]);
  const keep = new Set(graph.nodes.filter((n) => !hide.has(n.role) && !(hideWifi && n.meta?.wifi && n.role === 'endpoint') && !(hideOffline && n.meta?.offline)).map((n) => n.key));
  const edges = graph.edges.filter((e) => keep.has(e.a.node) && keep.has(e.b.node)).map((e) => ({ ...e, dim: vlan != null && !e.vlans.map(String).includes(String(vlan)) }));
  const lit = new Set(); for (const e of edges) if (!e.dim) { lit.add(e.a.node); lit.add(e.b.node); }
  const nodes = graph.nodes.filter((n) => keep.has(n.key)).map((n) => ({ ...n, dim: vlan != null && !lit.has(n.key) && !n.vlans.map(String).includes(String(vlan)) }));
  return { ...graph, nodes, edges };
}
