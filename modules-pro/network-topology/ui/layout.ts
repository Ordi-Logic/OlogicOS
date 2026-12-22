import { graphlib, layout as dagreLayout } from '@dagrejs/dagre';
import type { LayoutMode, Pos, TopoEdge, TopoNode } from './types';

export const NODE_W = 176;
export const NODE_H = 64;
/** Espacement minimal centre à centre : 240 px horizontalement, 160 px verticalement entre niveaux. */
export const GAP_X = 240;
export const GAP_Y = 160;
export const NODE_OVERLAP_PADDING = 32;

/** Résolution explicite des collisions de boîtes : pousse horizontalement les nœuds qui se recouvrent (marge incluse). */
export function resolveOverlaps(pos: Record<string, Pos>, padding = NODE_OVERLAP_PADDING): Record<string, Pos> {
  const out: Record<string, Pos> = Object.fromEntries(Object.entries(pos).map(([k, p]) => [k, { ...p }]));
  const keys = Object.keys(out);
  for (let pass = 0; pass < 8; pass++) {
    let moved = false;
    keys.sort((a, b) => out[a].y - out[b].y || out[a].x - out[b].x);
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
      const a = out[keys[i]]; const b = out[keys[j]];
      if (b.y - a.y >= NODE_H + padding) break;
      if (Math.abs(b.x - a.x) < NODE_W + padding) { b.x = a.x + (b.x >= a.x ? NODE_W + padding : -(NODE_W + padding)); moved = true; }
    }
    if (!moved) break;
  }
  return out;
}

/** Positions « Hiérarchique » : dagre, rang = niveau réseau (passerelle en haut). */
export function hierarchical(nodes: TopoNode[], edges: TopoEdge[]): Record<string, Pos> {
  const g = new graphlib.Graph();
  g.setGraph({ rankdir: 'TB', nodesep: GAP_X - NODE_W, ranksep: GAP_Y - NODE_H, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.key, { width: NODE_W, height: NODE_H });
  const ids = new Set(nodes.map((n) => n.key));
  for (const e of edges) if (ids.has(e.a.node) && ids.has(e.b.node)) {
    // orienter du plus proche de la passerelle vers le plus éloigné pour un arbre propre
    const la = nodes.find((n) => n.key === e.a.node)?.level ?? 99; const lb = nodes.find((n) => n.key === e.b.node)?.level ?? 99;
    if (la <= lb) g.setEdge(e.a.node, e.b.node); else g.setEdge(e.b.node, e.a.node);
  }
  dagreLayout(g);
  const out: Record<string, Pos> = {};
  for (const n of nodes) { const p = g.node(n.key); out[n.key] = { x: Math.round(p.x - NODE_W / 2), y: Math.round(p.y - NODE_H / 2) }; }
  return out;
}

/** Positions « Radial » : cœur au centre, un anneau par niveau, nœuds répartis par angle. */
export function radial(nodes: TopoNode[]): Record<string, Pos> {
  const byLevel = new Map<number, TopoNode[]>();
  for (const n of nodes) { const l = n.level ?? Math.max(1, ...nodes.map((x) => x.level ?? 0)) + 1; if (!byLevel.has(l)) byLevel.set(l, []); byLevel.get(l)!.push(n); }
  const out: Record<string, Pos> = {};
  for (const [level, list] of byLevel) {
    if (level === 0) { list.forEach((n, i) => { out[n.key] = { x: i * (NODE_W + 20) - NODE_W / 2, y: -NODE_H / 2 }; }); continue; }
    const r = Math.max(level * 230, (list.length * (NODE_W + 24)) / (2 * Math.PI));
    list.forEach((n, i) => { const a = (2 * Math.PI * i) / list.length - Math.PI / 2; out[n.key] = { x: Math.round(Math.cos(a) * r - NODE_W / 2), y: Math.round(Math.sin(a) * r - NODE_H / 2) }; });
  }
  return out;
}

/** « Personnalisé » : positions sauvegardées ; un nœud sans position prend celle du calcul hiérarchique. */
export function computePositions(mode: LayoutMode, nodes: TopoNode[], edges: TopoEdge[], saved: Record<string, Pos>): Record<string, Pos> {
  const auto = resolveOverlaps(mode === 'radial' ? radial(nodes) : hierarchical(nodes, edges));
  if (mode !== 'custom') return auto;
  const out: Record<string, Pos> = {};
  for (const n of nodes) out[n.key] = saved[n.key] ?? auto[n.key];
  return out;
}

/** VMs/LXC repliés : masque les enfants des hôtes `collapsed` et les arêtes associées. */
export function applyCollapse(nodes: TopoNode[], edges: TopoEdge[], collapsed: string[]) {
  const hidden = new Set(nodes.filter((n) => n.parent && collapsed.includes(n.parent)).map((n) => n.key));
  return { nodes: nodes.filter((n) => !hidden.has(n.key)), edges: edges.filter((e) => !hidden.has(e.a.node) && !hidden.has(e.b.node)) };
}

/** Débit → épaisseur du trait (100M fin, 1G standard, 10G épais). */
export const strokeWidth = (mbps: number | null) => (!mbps ? 1.5 : mbps >= 10000 ? 5 : mbps >= 1000 ? 3 : 1.5);

/** Durée d'animation d'une particule selon le trafic (bit/s) ; null = pas d'animation. */
export function particleDuration(rx: number | null, tx: number | null, mbps: number | null): number | null {
  const bps = Math.max(rx ?? 0, tx ?? 0); if (!bps) return null;
  const ratio = Math.min(1, bps / ((mbps ?? 1000) * 1e6));
  return Math.round((6 - 5 * Math.sqrt(ratio)) * 10) / 10; // 6 s (faible) → 1 s (saturé)
}

export const fmtBps = (b: number | null) => (b == null ? '—' : b >= 1e9 ? `${(b / 1e9).toFixed(1)} Gb/s` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} Mb/s` : b >= 1e3 ? `${Math.round(b / 1e3)} kb/s` : `${b} b/s`);
