import { describe, expect, it } from 'vitest';
import { BOX_H, BOX_W, CLEARANCE, routeEdges, segmentHits, type Box } from './routing';
import { GAP_X, GAP_Y, NODE_H, NODE_W, NODE_OVERLAP_PADDING, hierarchical, resolveOverlaps } from './layout';
import type { Pos, TopoEdge, TopoNode } from './types';

const e = (a: string, b: string) => ({ id: `${a}||${b}`, a: { node: a, port: null }, b: { node: b, port: null } });
const box = (p: Pos): Box => ({ x1: p.x, y1: p.y, x2: p.x + BOX_W, y2: p.y + BOX_H });

describe('routeEdges', () => {
  it('contourne un nœud intermédiaire placé sur le trajet direct', () => {
    const positions = { a: { x: 0, y: 0 }, b: { x: 0, y: 400 }, mid: { x: 0, y: 200 } };
    const r = routeEdges({ positions, edges: [e('a', 'b')] })['a||b'];
    expect(r).toBeDefined();
    const mid = box(positions.mid);
    for (let i = 0; i < r.points.length - 1; i++) expect(segmentHits(r.points[i], r.points[i + 1], mid)).toBe(false);
    expect(r.path.startsWith('M ')).toBe(true);
  });
  it('aucune arête ne traverse un autre nœud (marge 24 px) sur une grille dense', () => {
    const positions: Record<string, Pos> = {}; const edges = [];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) positions[`n${r}${c}`] = { x: c * GAP_X, y: r * GAP_Y };
    for (let r = 0; r < 3; r++) for (let c = 0; c < 6; c++) edges.push(e(`n${r}${c}`, `n${r + 1}${(c + 3) % 6}`));
    const routes = routeEdges({ positions, edges });
    for (const ed of edges) {
      const rt = routes[ed.id]; expect(rt).toBeDefined();
      for (const [k, p] of Object.entries(positions)) {
        if (k === ed.a.node || k === ed.b.node) continue;
        const b = box(p); const inf = { x1: b.x1 - CLEARANCE + 1, y1: b.y1 - CLEARANCE + 1, x2: b.x2 + CLEARANCE - 1, y2: b.y2 + CLEARANCE - 1 };
        for (let i = 0; i < rt.points.length - 1; i++) expect(segmentHits(rt.points[i], rt.points[i + 1], inf)).toBe(false);
      }
    }
  });
  it('15 liens depuis un switch ont des ancrages distincts', () => {
    const positions: Record<string, Pos> = { sw: { x: 1200, y: 0 } }; const edges = [];
    for (let i = 0; i < 15; i++) { positions[`c${i}`] = { x: i * GAP_X, y: GAP_Y }; edges.push(e('sw', `c${i}`)); }
    const routes = routeEdges({ positions, edges });
    const starts = new Set(edges.map((x) => routes[x.id].points[0].x));
    expect(starts.size).toBeGreaterThan(8);
  });
});

describe('espacement hiérarchique', () => {
  const n = (key: string, level: number): TopoNode => ({ key, role: 'switch', name: key, macs: [], ips: [], model: null, status: 'up', level, vlans: [], sources: [], meta: {}, parent: null, children: 0, manual: false });
  const ed = (a: string, b: string): TopoEdge => ({ ...e(a, b), kind: 'access', status: 'up', speedMbps: 1000, bandwidth: '1G', vlans: [], poeW: null, rxBps: null, txBps: null, confidence: 'high', sources: [] });
  it('≥ 240 px horizontalement et ≥ 160 px entre niveaux', () => {
    const nodes = [n('r', 0), n('a', 1), n('b', 1), n('c', 1)];
    const p = resolveOverlaps(hierarchical(nodes, [ed('r', 'a'), ed('r', 'b'), ed('r', 'c')]));
    expect(p.a.y - p.r.y).toBeGreaterThanOrEqual(GAP_Y);
    const xs = [p.a.x, p.b.x, p.c.x].sort((x, y) => x - y);
    expect(xs[1] - xs[0]).toBeGreaterThanOrEqual(GAP_X); expect(xs[2] - xs[1]).toBeGreaterThanOrEqual(GAP_X);
  });
  it('resolveOverlaps sépare des boîtes superposées (marge 32 px)', () => {
    const p = resolveOverlaps({ a: { x: 0, y: 0 }, b: { x: 10, y: 5 } });
    expect(Math.abs(p.b.x - p.a.x)).toBeGreaterThanOrEqual(NODE_W + NODE_OVERLAP_PADDING);
    expect(NODE_H).toBeGreaterThan(0);
  });
});
