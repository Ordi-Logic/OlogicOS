import type { Edge } from '@xyflow/react';
import { nodeHeight, portsOf, RANK, type FlowNode } from './model';

// Géométrie du canevas : les liens doivent aller de gauche à droite, ne traverser aucun bloc et les blocs ne se chevauchent pas.
// Les courbes sont celles de ReactFlow (Bézier, poignées à droite → à gauche), échantillonnées.
export const NODE_W = 192;
export const GAP = 28; // écart horizontal minimal entre la sortie d'un bloc et l'entrée du suivant
const MARGIN = 6; // marge autour d'un bloc pour la détection de traversée
const SPACING = 36; // écart vertical entre blocs d'une colonne
const COL_STEP = NODE_W + 90;
const SAMPLES = 32;

interface Pt { x: number; y: number }
interface Rect { x: number; y: number; w: number; h: number }

const sizeOf = (n: FlowNode) => ({ w: n.measured?.width ?? NODE_W, h: Math.max(n.measured?.height ?? 0, nodeHeight(n.data.type, n.data.params)) });
const rectOf = (n: FlowNode): Rect => ({ x: n.position.x, y: n.position.y, ...sizeOf(n) });
export const sourcePoint = (n: FlowNode, port?: string | null): Pt => {
  const { w, h } = sizeOf(n); const ports = portsOf(n.data.type, n.data.params); const i = ports && port ? ports.indexOf(port) : -1;
  return { x: n.position.x + w, y: n.position.y + (ports && i >= 0 ? (h * (i + 1)) / (ports.length + 1) : h / 2) };
};
export const targetPoint = (n: FlowNode): Pt => ({ x: n.position.x, y: n.position.y + sizeOf(n).h / 2 });

/** Points de la courbe de ReactFlow (poignée droite → poignée gauche : points de contrôle à la moitié de l'écart horizontal). */
export function curvePoints(s: Pt, t: Pt): Pt[] {
  const off = (t.x - s.x) / 2; const pts: Pt[] = [];
  for (let i = 0; i <= SAMPLES; i += 1) {
    const u = i / SAMPLES; const v = 1 - u;
    const x = v ** 3 * s.x + 3 * v * v * u * (s.x + off) + 3 * v * u * u * (t.x - off) + u ** 3 * t.x;
    const y = v ** 3 * s.y + 3 * v * v * u * s.y + 3 * v * u * u * t.y + u ** 3 * t.y;
    pts.push({ x, y });
  }
  return pts;
}
const inside = (p: Pt, r: Rect, m: number) => p.x > r.x - m && p.x < r.x + r.w + m && p.y > r.y - m && p.y < r.y + r.h + m;
const overlap = (a: Rect, b: Rect, m: number) => a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;

export type LinkProblem = 'rank';
interface Link { source: string; target: string; sourceHandle?: string | null }

/** Blocs traversés par la courbe d'un lien (hors source et cible). */
export function blockers(nodes: FlowNode[], l: Link): FlowNode[] {
  const s = nodes.find((n) => n.id === l.source); const t = nodes.find((n) => n.id === l.target);
  if (!s || !t) return [];
  const pts = curvePoints(sourcePoint(s, l.sourceHandle), targetPoint(t));
  return nodes.filter((n) => n.id !== s.id && n.id !== t.id && pts.some((p) => inside(p, rectOf(n), MARGIN)));
}
/** Problème d'un lien : seul l'ordre des phases est contraint (sémantique du workflow). La position des blocs est libre : `routeLink` ajuste le trajet. */
export function linkProblem(nodes: FlowNode[], l: Link): LinkProblem | null {
  const s = nodes.find((n) => n.id === l.source); const t = nodes.find((n) => n.id === l.target);
  if (!s || !t || s.id === t.id || RANK[t.data.type] < RANK[s.data.type] || t.data.type === 'input' || s.data.type === 'output') return 'rank';
  return null;
}
/** Liens fautifs (ordre des phases, par id) et blocs qui se chevauchent (information : utilisée pour ranger un graphe sans positions à l'ouverture). */
export function problems(nodes: FlowNode[], edges: Edge[]): { edges: Map<string, LinkProblem>; overlaps: Set<string> } {
  const bad = new Map<string, LinkProblem>(); const overlaps = new Set<string>();
  for (const e of edges) { const p = linkProblem(nodes, e); if (p) bad.set(e.id, p); }
  for (let i = 0; i < nodes.length; i += 1) for (let j = i + 1; j < nodes.length; j += 1) {
    if (overlap(rectOf(nodes[i]!), rectOf(nodes[j]!), 8)) { overlaps.add(nodes[i]!.id); overlaps.add(nodes[j]!.id); }
  }
  return { edges: bad, overlaps };
}
/**
 * Emplacement libre le plus proche (même colonne, décalé verticalement) : pas de chevauchement de bloc (les liens contournent seuls).
 * Retourne `desired` si rien n'est libre (les problèmes restent alors signalés par l'éditeur).
 */
export function freeSpot(nodes: FlowNode[], _edges: Edge[], desired: Pt, height: number): Pt {
  const step = height + SPACING;
  const ok = (p: Pt) => {
    const r: Rect = { x: p.x, y: p.y, w: NODE_W, h: height };
    return !nodes.some((n) => overlap(r, rectOf(n), 12));
  };
  for (let k = 0; k < 20; k += 1) {
    const dy = Math.ceil(k / 2) * step * (k % 2 === 1 ? 1 : -1);
    const p = { x: desired.x, y: desired.y + dy };
    if (ok(p)) return p;
  }
  return desired;
}

/** Disposition en colonnes (profondeur = plus long chemin depuis l'entrée), lignes triées par barycentre (les liens contournent les blocs à l'affichage). */
export function autoLayout(nodes: FlowNode[], edges: Edge[]): FlowNode[] {
  const depth = new Map(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let changed = false;
    for (const e of edges) { const d = (depth.get(e.source) ?? 0) + 1; if (d > (depth.get(e.target) ?? 0)) { depth.set(e.target, d); changed = true; } }
    if (!changed) break;
  }
  const withIn = new Set(edges.map((e) => e.target));
  const col = (n: FlowNode) => (withIn.has(n.id) || n.data.type === 'input' ? depth.get(n.id) ?? 0 : Math.min(RANK[n.data.type], 3)); // bloc isolé : colonne de sa phase
  const cols = new Map<number, FlowNode[]>();
  for (const n of nodes) { const c = col(n); cols.set(c, [...(cols.get(c) ?? []), n]); }
  const pos = new Map<string, Pt>(nodes.map((n) => [n.id, { ...n.position }]));
  const centerY = (id: string) => { const n = nodes.find((x) => x.id === id)!; return (pos.get(id)?.y ?? 0) + sizeOf(n).h / 2; };
  for (const c of [...cols.keys()].sort((a, b) => a - b)) {
    const list = cols.get(c)!;
    const want = (n: FlowNode) => { const ps = edges.filter((e) => e.target === n.id && col(nodes.find((x) => x.id === e.source)!) < c).map((e) => centerY(e.source)); return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length - sizeOf(n).h / 2 : n.position.y; };
    const sorted = list.map((n) => ({ n, y: want(n) })).sort((a, b) => a.y - b.y || a.n.id.localeCompare(b.n.id));
    let floor = -Infinity;
    for (const { n, y } of sorted) { const at = Math.max(y, floor); pos.set(n.id, { x: c * COL_STEP, y: at }); floor = at + sizeOf(n).h + SPACING; }
  }
  const out = nodes.map((n) => ({ ...n, position: pos.get(n.id)! }));
  // Recentre sur y = 0 pour un rendu stable.
  const minY = Math.min(...out.map((n) => n.position.y));
  return out.map((n) => ({ ...n, position: { x: Math.round(n.position.x), y: Math.round(n.position.y - minY) } }));
}

// ── Routage : un lien qui traverserait un bloc le contourne (par le dessus ou le dessous), la position des blocs n'est jamais contrainte ──
const LANE = 16; // distance des couloirs verticaux à la sortie / l'entrée
const RADIUS = 10;
const hitsRect = (a: Pt, b: Pt, r: Rect): boolean => {
  const x0 = Math.min(a.x, b.x); const x1 = Math.max(a.x, b.x); const y0 = Math.min(a.y, b.y); const y1 = Math.max(a.y, b.y);
  return x1 > r.x - MARGIN && x0 < r.x + r.w + MARGIN && y1 > r.y - MARGIN && y0 < r.y + r.h + MARGIN;
};
const clear = (pts: Pt[], rects: Rect[]) => pts.every((p, i) => i === 0 || rects.every((r) => !hitsRect(pts[i - 1]!, p, r)));
const length = (pts: Pt[]) => pts.reduce((sum, p, i) => (i ? sum + Math.abs(p.x - pts[i - 1]!.x) + Math.abs(p.y - pts[i - 1]!.y) : 0), 0);

/** Polyligne orthogonale arrondie (coins de rayon `RADIUS`). */
export function roundedPath(pts: Pt[]): string {
  const q = pts.filter((p, i) => i === 0 || p.x !== pts[i - 1]!.x || p.y !== pts[i - 1]!.y);
  let d = `M ${q[0]!.x} ${q[0]!.y}`;
  for (let i = 1; i < q.length - 1; i += 1) {
    const a = q[i - 1]!; const b = q[i]!; const c = q[i + 1]!;
    const r = Math.min(RADIUS, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2);
    const ua = { x: Math.sign(a.x - b.x), y: Math.sign(a.y - b.y) }; const uc = { x: Math.sign(c.x - b.x), y: Math.sign(c.y - b.y) };
    d += ` L ${b.x + ua.x * r} ${b.y + ua.y * r} Q ${b.x} ${b.y} ${b.x + uc.x * r} ${b.y + uc.y * r}`;
  }
  return `${d} L ${q.at(-1)!.x} ${q.at(-1)!.y}`;
}

/**
 * Trajet d'un lien entre deux points : `null` si la courbe de ReactFlow est libre (affichage par défaut), sinon le plus court
 * chemin orthogonal (sortie → couloir → rangée libre au-dessus/au-dessous des blocs → couloir → entrée) qui ne traverse aucun bloc.
 * Un lien « en arrière » (cible à gauche de la source) est toujours routé : la rangée contourne aussi la source et la cible.
 * Si rien n'est libre, `null` (courbe par défaut).
 */
export function routeLink(nodes: FlowNode[], l: { source: string; target: string }, s: Pt, t: Pt): { path: string; mid: Pt } | null {
  const others = nodes.filter((n) => n.id !== l.source && n.id !== l.target).map(rectOf);
  const ends = nodes.filter((n) => n.id === l.source || n.id === l.target).map(rectOf);
  const backward = t.x - s.x < 2 * LANE;
  if (!backward && (!others.length || !curvePoints(s, t).some((p) => others.some((r) => inside(p, r, MARGIN))))) return null;
  const lane = backward ? LANE : Math.min(LANE, Math.max(2, (t.x - s.x) / 2));
  const x1 = s.x + lane; const x2 = t.x - lane;
  const all = backward ? [...others, ...ends] : others;
  const rows = [...new Set(all.flatMap((r) => [r.y - 14, r.y + r.h + 14]))];
  let best: Pt[] | null = null;
  for (const y of rows) {
    const pts = [s, { x: x1, y: s.y }, { x: x1, y }, { x: x2, y }, { x: x2, y: t.y }, t];
    if (clear(pts, others) && clear([pts[2]!, pts[3]!], ends) && (!best || length(pts) < length(best))) best = pts;
  }
  if (!best) return null;
  return { path: roundedPath(best), mid: { x: (best[2]!.x + best[3]!.x) / 2, y: best[2]!.y } };
}
