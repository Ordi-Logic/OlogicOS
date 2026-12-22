import type { Pos, TopoEdge } from './types';

/** Routage orthogonal des liaisons avec contournement des nœuds. Fonctions pures (aucune E/S, aucun DOM). */

export const BOX_W = 176;
export const BOX_H = 48;
export const CLEARANCE = 24;
const STUB = 14;
const TURN_COST = 24;
const MAX_EXPANSIONS = 20_000;
const ANCHOR_STEP = 14;
const LANE_STEP = 8;
const REGION = 240;

export interface Box { x1: number; y1: number; x2: number; y2: number }
export interface Route { path: string; points: Pos[]; label: Pos }
type Dir = 0 | 1 | 2 | 3; // 0 droite, 1 bas, 2 gauche, 3 haut

const rawBox = (p: Pos): Box => ({ x1: p.x, y1: p.y, x2: p.x + BOX_W, y2: p.y + BOX_H });
const inflate = (b: Box, m: number): Box => ({ x1: b.x1 - m, y1: b.y1 - m, x2: b.x2 + m, y2: b.y2 + m });

/** Segment axial [a→b] qui pénètre strictement à l'intérieur de la boîte. */
export function segmentHits(a: Pos, b: Pos, box: Box): boolean {
  const x1 = Math.min(a.x, b.x); const x2 = Math.max(a.x, b.x); const y1 = Math.min(a.y, b.y); const y2 = Math.max(a.y, b.y);
  return x2 > box.x1 && x1 < box.x2 && y2 > box.y1 && y1 < box.y2;
}
const clear = (a: Pos, b: Pos, boxes: Box[]) => !boxes.some((bx) => segmentHits(a, b, bx));

/** Chemin SVG polyligne orthogonal à coins arrondis (Q). */
export function roundedPath(pts: Pos[], radius = 10): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1]; const c = pts[i]; const n = pts[i + 1];
    const l1 = Math.abs(c.x - p.x) + Math.abs(c.y - p.y); const l2 = Math.abs(n.x - c.x) + Math.abs(n.y - c.y);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    const ax = c.x - Math.sign(c.x - p.x) * r; const ay = c.y - Math.sign(c.y - p.y) * r;
    const bx = c.x + Math.sign(n.x - c.x) * r; const by = c.y + Math.sign(n.y - c.y) * r;
    d += ` L ${ax} ${ay} Q ${c.x} ${c.y} ${bx} ${by}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

/** Supprime les points dupliqués et fusionne les segments colinéaires. */
function simplify(pts: Pos[]): Pos[] {
  const out: Pos[] = [];
  for (const p of pts) { const l = out[out.length - 1]; if (!l || l.x !== p.x || l.y !== p.y) out.push(p); }
  const res: Pos[] = [];
  for (const p of out) {
    while (res.length >= 2) {
      const a = res[res.length - 2]; const b = res[res.length - 1];
      if ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y)) res.pop(); else break;
    }
    res.push(p);
  }
  return res;
}

const uniqSorted = (v: number[]) => [...new Set(v.map((x) => Math.round(x)))].sort((a, b) => a - b);

/** Couloirs libres : milieux des intervalles vides entre les boîtes (rangées / colonnes). */
function corridors(intervals: [number, number][]): number[] {
  const s = intervals.slice().sort((a, b) => a[0] - b[0]); const out: number[] = []; let end = -Infinity;
  for (const [a, b] of s) { if (end !== -Infinity && a > end) out.push((end + a) / 2); end = Math.max(end, b); }
  return out;
}

interface Req { s: Pos; t: Pos; sDir: Dir; tDir: Dir; obstacles: Box[]; hardBoxes: Box[]; laneY: number | null }
const DV: Pos[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];

/** A* orthogonal sur grille éparse (coût = longueur + virages). `null` si budget épuisé ou aucun chemin. */
function astar({ s, t, sDir, obstacles, hardBoxes, laneY }: Req): Pos[] | null {
  const minX = Math.min(s.x, t.x) - REGION; const maxX = Math.max(s.x, t.x) + REGION; const minY = Math.min(s.y, t.y) - REGION; const maxY = Math.max(s.y, t.y) + REGION;
  const near = obstacles.filter((b) => b.x2 > minX && b.x1 < maxX && b.y2 > minY && b.y1 < maxY);
  const hard = hardBoxes.filter((b) => b.x2 > minX && b.x1 < maxX && b.y2 > minY && b.y1 < maxY);
  const blockers = [...near, ...hard];
  const rawNear = hardBoxes.filter((b) => b.x2 > minX && b.x1 < maxX && b.y2 > minY && b.y1 < maxY);
  const xs = uniqSorted([s.x, t.x, ...near.flatMap((b) => [b.x1, b.x2]), ...corridors(rawNear.map((b) => [b.x1, b.x2]))]).filter((x) => x >= minX && x <= maxX);
  const ys = uniqSorted([s.y, t.y, ...(laneY != null ? [laneY] : []), ...near.flatMap((b) => [b.y1, b.y2]), ...corridors(rawNear.map((b) => [b.y1, b.y2]))]).filter((y) => y >= minY && y <= maxY);
  const xi = new Map(xs.map((x, i) => [x, i])); const yi = new Map(ys.map((y, i) => [y, i]));
  const si = xi.get(Math.round(s.x)); const sj = yi.get(Math.round(s.y)); const ti = xi.get(Math.round(t.x)); const tj = yi.get(Math.round(t.y));
  if (si == null || sj == null || ti == null || tj == null) return null;
  const idx = (i: number, j: number, d: number) => (i * ys.length + j) * 4 + d;
  const dist = new Map<number, number>(); const prev = new Map<number, number>();
  // file de priorité binaire minimaliste
  const heap: [number, number][] = [];
  const push = (f: number, k: number) => { heap.push([f, k]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
  const pop = () => { const top = heap[0]; const last = heap.pop()!; if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1; const r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
  const h = (i: number, j: number) => Math.abs(xs[i] - xs[ti]) + Math.abs(ys[j] - ys[tj]);
  const start = idx(si, sj, sDir); dist.set(start, 0); push(h(si, sj), start);
  let expansions = 0;
  while (heap.length) {
    const [, k] = pop(); const d = k % 4; const cell = (k - d) / 4; const j = cell % ys.length; const i = (cell - j) / ys.length;
    if (i === ti && j === tj) {
      const pts: Pos[] = []; let cur: number | undefined = k;
      while (cur != null) { const dd = cur % 4; const c = (cur - dd) / 4; const jj = c % ys.length; pts.unshift({ x: xs[(c - jj) / ys.length], y: ys[jj] }); cur = prev.get(cur); }
      return pts;
    }
    if (++expansions > MAX_EXPANSIONS) return null;
    const g = dist.get(k)!;
    for (let nd = 0 as Dir; nd < 4; nd = (nd + 1) as Dir) {
      if (nd === ((d + 2) % 4)) continue; // pas de demi-tour
      const ni = i + DV[nd].x; const nj = j + DV[nd].y;
      if (ni < 0 || nj < 0 || ni >= xs.length || nj >= ys.length) continue;
      const a = { x: xs[i], y: ys[j] }; const b = { x: xs[ni], y: ys[nj] };
      if (!clear(a, b, blockers)) continue;
      const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      const lanePenalty = laneY != null && nd % 2 === 0 && a.y !== laneY ? len * 0.4 : 0;
      const ng = g + len + lanePenalty + (nd !== d ? TURN_COST : 0);
      const nk = idx(ni, nj, nd);
      if (ng < (dist.get(nk) ?? Infinity)) { dist.set(nk, ng); prev.set(nk, k); push(ng + h(ni, nj), nk); }
    }
  }
  return null;
}

/** Tracé direct en 3 segments (vertical – couloir horizontal – vertical) ; `null` s'il traverse un obstacle. */
function direct(s: Pos, t: Pos, vertical: boolean, laneY: number, boxes: Box[]): Pos[] | null {
  const pts = vertical ? [s, { x: s.x, y: laneY }, { x: t.x, y: laneY }, t] : [s, { x: (s.x + t.x) / 2, y: s.y }, { x: (s.x + t.x) / 2, y: t.y }, t];
  for (let i = 0; i < pts.length - 1; i++) if (!clear(pts[i], pts[i + 1], boxes)) return null;
  return pts;
}

const longestMid = (pts: Pos[]): Pos => {
  let best = 0; let at = { x: pts[0].x, y: pts[0].y };
  for (let i = 0; i < pts.length - 1; i++) { const l = Math.abs(pts[i + 1].x - pts[i].x) + Math.abs(pts[i + 1].y - pts[i].y); if (l > best) { best = l; at = { x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2 }; } }
  return at;
};

export interface RouteInput { positions: Record<string, Pos>; edges: Pick<TopoEdge, 'id' | 'a' | 'b'>[] }

/**
 * Calcule le tracé de chaque arête. Les liens d'un même nœud sont répartis sur son bord (points d'ancrage décalés)
 * et sur des couloirs légèrement décalés (`laneOffset`) pour éviter l'effet « toile d'araignée ».
 * Une arête sans tracé calculable est absente du résultat (l'appelant retombe sur `smoothstep`).
 */
export function routeEdges({ positions, edges }: RouteInput): Record<string, Route> {
  const keys = Object.keys(positions);
  const raws = new Map(keys.map((k) => [k, rawBox(positions[k])]));
  const infl = new Map(keys.map((k) => [k, inflate(raws.get(k)!, CLEARANCE)]));
  const gaps = corridors(keys.map((k) => [raws.get(k)!.y1, raws.get(k)!.y2]));
  const usable = edges.filter((e) => positions[e.a.node] && positions[e.b.node]);

  // Orientation : bas du nœud supérieur → haut du nœud inférieur ; côtés si les deux nœuds sont (presque) sur la même rangée.
  const meta = usable.map((e) => {
    const A = positions[e.a.node]; const B = positions[e.b.node];
    const [up, down] = A.y <= B.y ? [e.a.node, e.b.node] : [e.b.node, e.a.node];
    const vertical = positions[down].y - (positions[up].y + BOX_H) >= CLEARANCE;
    return { e, up, down, vertical };
  });
  // répartition des ancres par (nœud, côté)
  const slots = new Map<string, typeof meta>();
  const slotKey = (m: (typeof meta)[number], end: 'up' | 'down') => `${end === 'up' ? m.up : m.down}|${m.vertical ? (end === 'up' ? 'b' : 't') : (positions[m.up].x <= positions[m.down].x === (end === 'up') ? 'r' : 'l')}`;
  for (const m of meta) for (const end of ['up', 'down'] as const) { const k = slotKey(m, end); (slots.get(k) ?? slots.set(k, []).get(k)!).push(m); }
  const offsetOf = (m: (typeof meta)[number], end: 'up' | 'down') => {
    const list = slots.get(slotKey(m, end))!;
    const other = (x: (typeof meta)[number]) => positions[end === 'up' ? x.down : x.up];
    const sorted = list.slice().sort((p, q) => (m.vertical ? other(p).x - other(q).x : other(p).y - other(q).y) || p.e.id.localeCompare(q.e.id));
    const i = sorted.indexOf(m); const n = sorted.length;
    const lim = (m.vertical ? BOX_W : BOX_H) / 2 - 8;
    return Math.max(-lim, Math.min(lim, (i - (n - 1) / 2) * ANCHOR_STEP));
  };

  const out: Record<string, Route> = {};
  for (const m of meta) {
    const U = positions[m.up]; const D = positions[m.down];
    let s: Pos; let t: Pos; let sDir: Dir; let tDir: Dir; let ss: Pos; let tt: Pos;
    if (m.vertical) {
      s = { x: U.x + BOX_W / 2 + offsetOf(m, 'up'), y: U.y + BOX_H }; t = { x: D.x + BOX_W / 2 + offsetOf(m, 'down'), y: D.y };
      ss = { x: s.x, y: s.y + STUB }; tt = { x: t.x, y: t.y - STUB }; sDir = 1; tDir = 1;
    } else {
      const leftToRight = U.x <= D.x;
      s = { x: leftToRight ? U.x + BOX_W : U.x, y: U.y + BOX_H / 2 + offsetOf(m, 'up') }; t = { x: leftToRight ? D.x : D.x + BOX_W, y: D.y + BOX_H / 2 + offsetOf(m, 'down') };
      ss = { x: s.x + (leftToRight ? STUB : -STUB), y: s.y }; tt = { x: t.x + (leftToRight ? -STUB : STUB), y: t.y }; sDir = leftToRight ? 0 : 2; tDir = sDir;
    }
    ss = { x: Math.round(ss.x), y: Math.round(ss.y) }; tt = { x: Math.round(tt.x), y: Math.round(tt.y) };
    const others = keys.filter((k) => k !== m.e.a.node && k !== m.e.b.node);
    const obstacles = others.map((k) => infl.get(k)!);
    const hardBoxes = [raws.get(m.e.a.node)!, raws.get(m.e.b.node)!];
    // couloir : milieu de la bande libre juste sous le nœud supérieur, décalé par lien du même tronc
    const gap = gaps.find((g) => g > ss.y - 1) ?? (ss.y + tt.y) / 2;
    const upSlot = slots.get(slotKey(m, 'up'))!; const idx = upSlot.indexOf(m);
    const laneY = Math.round(Math.min(Math.max(gap, ss.y), tt.y) + (idx - (upSlot.length - 1) / 2) * LANE_STEP);
    const mid = direct(ss, tt, m.vertical, laneY, [...obstacles, ...hardBoxes]);
    const body = mid ?? astar({ s: ss, t: tt, sDir, tDir, obstacles, hardBoxes, laneY: m.vertical ? laneY : null });
    if (!body) continue;
    const pts = simplify([s, ...body, t]);
    out[m.e.id] = { path: roundedPath(pts), points: pts, label: longestMid(pts) };
  }
  return out;
}
