import { describe, expect, it, vi, beforeAll } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { getI18n } from 'react-i18next';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import { applyCollapse, computePositions, fmtBps, particleDuration, strokeWidth } from './layout';
import type { TopoEdge, TopoGraph, TopoNode } from './types';

const node = (key: string, role: TopoNode['role'], level: number | null, extra: Partial<TopoNode> = {}): TopoNode => ({ key, role, name: key, macs: [], ips: [], model: null, status: 'up', level, vlans: [], sources: [], meta: {}, parent: null, children: 0, manual: false, ...extra });
const edge = (a: string, b: string, extra: Partial<TopoEdge> = {}): TopoEdge => ({ id: `${a}||${b}`, a: { node: a, port: null }, b: { node: b, port: null }, kind: 'access', status: 'up', speedMbps: 1000, bandwidth: '1G', vlans: [], poeW: null, rxBps: null, txBps: null, confidence: 'high', sources: [], ...extra });
const NODES = [node('fw', 'gateway', 0), node('sw', 'switch', 1), node('ap', 'wifi-ap', 2), node('pve', 'hypervisor', 2, { children: 1 }), node('vm', 'vm', 3, { parent: 'pve' })];
const EDGES = [edge('fw', 'sw'), edge('sw', 'ap', { kind: 'poe', poeW: 9.5 }), edge('sw', 'pve', { speedMbps: 10000 }), edge('pve', 'vm', { kind: 'virtual' })];

describe('layout pur', () => {
  it('hiérarchique : la passerelle est au-dessus du switch, lui-même au-dessus des feuilles', () => {
    const p = computePositions('hierarchical', NODES, EDGES, {});
    expect(p.fw.y).toBeLessThan(p.sw.y); expect(p.sw.y).toBeLessThan(p.ap.y);
  });
  it('radial : un nœud par position distincte, cœur proche de l\'origine', () => {
    const p = computePositions('radial', NODES, EDGES, {});
    expect(new Set(Object.values(p).map((v) => `${v.x},${v.y}`)).size).toBe(NODES.length);
    expect(Math.abs(p.fw.x) + Math.abs(p.fw.y)).toBeLessThan(200);
  });
  it('personnalisé : positions sauvegardées prioritaires, repli automatique sinon', () => {
    const p = computePositions('custom', NODES, EDGES, { sw: { x: 7, y: 9 } });
    expect(p.sw).toEqual({ x: 7, y: 9 }); expect(p.fw).toBeDefined();
  });
  it('repli : masque les invités de l\'hôte replié et leurs liens', () => {
    const r = applyCollapse(NODES, EDGES, ['pve']);
    expect(r.nodes.map((n) => n.key)).not.toContain('vm'); expect(r.edges.find((e) => e.b.node === 'vm')).toBeUndefined();
  });
  it('épaisseur, particules et débits', () => {
    expect(strokeWidth(10000)).toBeGreaterThan(strokeWidth(1000)); expect(strokeWidth(1000)).toBeGreaterThan(strokeWidth(100));
    expect(particleDuration(null, null, 1000)).toBeNull();
    expect(particleDuration(9e8, 0, 1000)!).toBeLessThan(particleDuration(1e6, 0, 1000)!);
    expect(fmtBps(2.5e9)).toBe('2.5 Gb/s'); expect(fmtBps(null)).toBe('—');
  });
});

const graph: TopoGraph = {
  nodes: NODES, edges: EDGES, anomalies: [], vlans: ['10', '20'], builtAt: 1, failedSources: [],
  summary: { nodes: 5, roles: { gateway: 1, switch: 1, 'wifi-ap': 1, hypervisor: 1, vm: 1 }, links: { total: 4, up: 3, degraded: 0, down: 1 }, poeTotalW: 9.5, anomalyCount: 0, anomalies: [] },
};
const apiFetch = vi.fn(async (p: string) => (p.includes('/graph') ? graph : { positions: {}, manualNodes: [], manualEdges: [], groups: [], collapsed: [], layoutMode: 'hierarchical', rev: 0 }));
const open = vi.fn();
vi.mock('@ologicos/sdk', async (orig) => ({
  ...(await orig<typeof import('@ologicos/sdk')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...(a as [string])),
  useModuleEvents: () => undefined, useAuthRole: () => true,
  useOpenWorkspace: () => open,
  useInstances: () => ({ data: [{ id: 'i1', name: 'topo', enabled: true, status: 'ok', config: {} }] }),
}));

beforeAll(async () => {
  await import('@ologicos/sdk');
  const i18n = getI18n();
  i18n.addResourceBundle('fr', 'mod:network-topology', fr, true, true);
  i18n.addResourceBundle('en', 'mod:network-topology', en, true, true);
  await i18n.changeLanguage('fr');
});

describe('Widget', () => {
  it('affiche les compteurs par catégorie, liens actifs/coupés, PoE et ouvre la carte', async () => {
    const { default: Widget } = await import('./Widget');
    render(<Widget instanceId="i1" mode="single" />);
    await waitFor(() => expect(screen.getByTestId('topo-links')).toHaveTextContent('3'));
    expect(screen.getByTestId('topo-links')).toHaveTextContent('1');
    expect(screen.getByText(/9\.5 W/)).toBeInTheDocument();
    expect(screen.getByText('Switches')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('topo-open'));
    expect(open).toHaveBeenCalledWith('network-topology', expect.objectContaining({ instanceId: 'i1' }));
  });
});

describe('Inspector : voisins LLDP/CDP', () => {
  const node = { key: 'nb:10.0.0.60', role: 'wifi-ap', name: 'AP3802i-Bureau', macs: [], ips: ['10.0.0.60'], model: 'Cisco AIR-AP3802I-A-K9', status: 'up', level: 2, vlans: [], sources: [], meta: { discovered: true, importable: true, discoveredBy: ['CDP'] }, parent: null, children: 0, manual: false } as const;
  it('nœud découvert : bouton d\'import en 1 clic ; lien : protocole de découverte', async () => {
    const { Inspector } = await import('./components/Inspector');
    const onImport = vi.fn();
    const { unmount } = render(<Inspector node={node as never} nodes={[node as never]} onClose={() => undefined} onImport={onImport} />);
    fireEvent.click(screen.getByTestId('topo-import'));
    expect(onImport).toHaveBeenCalledWith('nb:10.0.0.60');
    unmount();
    render(<Inspector node={{ ...node, meta: { ...node.meta, importable: false } } as never} nodes={[node as never]} onClose={() => undefined} onImport={onImport} />);
    expect(screen.queryByTestId('topo-import')).toBeNull();
  });
});
