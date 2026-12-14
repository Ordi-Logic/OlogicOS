import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, useUpdateNodeInternals, type Edge, type Node, type NodeMouseHandler } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { Button, inputClass, useAuthRole } from '@ologicos/sdk';
import { Inspector } from './components/Inspector';
import { LinkEdgeView } from './components/LinkEdge';
import { TopoNodeView, type NodeData } from './components/TopoNode';
import { applyCollapse, computePositions } from './layout';
import { routeEdges } from './routing';
import { importNode, searchNode, useLayout, useTopology } from './useTopology';
import type { LayoutMode, Pos } from './types';

export interface WorkspaceProps { initialInstanceId?: string }

const nodeTypes = { topo: TopoNodeView };
const edgeTypes = { link: LinkEdgeView };
const MAX_ANIMATED = 80;
const MAX_LIVE_ROUTING = 120;
const NO_DRAG: Record<string, Pos> = {};
const FILTERS_KEY = 'topo.filters';
const loadFilters = (): { infraOnly: boolean; hideOffline: boolean } => { try { const v = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? '{}'); return { infraOnly: !!v.infraOnly, hideOffline: !!v.hideOffline }; } catch { return { infraOnly: false, hideOffline: false }; } };
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function Toggle({ on, set, label, id, disabled }: { on: boolean; set: (v: boolean) => void; label: string; id: string; disabled?: boolean }) {
  return <label className={`inline-flex items-center gap-1.5 text-xs text-hud-text ${disabled ? 'opacity-50' : 'cursor-pointer'}`}><input type="checkbox" data-testid={id} disabled={disabled} checked={on} onChange={(e) => set(e.target.checked)} />{label}</label>;
}

function Canvas({ initialInstanceId }: WorkspaceProps) {
  const { t } = useTranslation('mod:network-topology');
  const canWrite = useAuthRole(['admin', 'operator']);
  const rf = useReactFlow();
  const updateInternals = useUpdateNodeInternals();
  const [showVirtual, setShowVirtual] = useState(false);
  const [showWifi, setShowWifi] = useState(false);
  const [showDiscovered, setShowDiscovered] = useState(false);
  const [filters, setFilters] = useState(loadFilters);
  const setFilter = (k: 'infraOnly' | 'hideOffline', v: boolean) => setFilters((f) => { const n = { ...f, [k]: v }; try { localStorage.setItem(FILTERS_KEY, JSON.stringify(n)); } catch { /* stockage indisponible */ } return n; });
  const [hover, setHover] = useState<{ node?: string; edge?: string } | null>(null);
  const [drag, setDrag] = useState<Record<string, Pos>>({});
  const [vlan, setVlan] = useState<string | null>(null);
  const [mode, setMode] = useState<LayoutMode | null>(null);
  const [selNode, setSelNode] = useState<string | null>(null);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ node: string; path: string[]; pathEdges: [string, string][] } | null>(null);
  const [notFound, setNotFound] = useState(false);
  const { layout, setLayout, save, conflict, reloadLayout } = useLayout();

  const hide = useMemo(() => [...(showVirtual ? [] : ['vm', 'lxc']), ...(showDiscovered ? [] : ['endpoint', 'iot'])], [showVirtual, showDiscovered]);
  const { graph, error, loading, rebuild } = useTopology(initialInstanceId, { vlan, hide, hideWifi: !showWifi, hideOffline: filters.hideOffline, infraOnly: filters.infraOnly });
  const effMode: LayoutMode = mode ?? layout.layoutMode ?? 'hierarchical';

  const view = useMemo(() => (graph ? applyCollapse(graph.nodes, graph.edges, layout.collapsed) : { nodes: [], edges: [] }), [graph, layout.collapsed]);
  const positions = useMemo(() => computePositions(effMode, view.nodes, view.edges, layout.positions), [effMode, view, layout.positions]);
  const live = view.nodes.length <= MAX_LIVE_ROUTING ? drag : NO_DRAG;
  const routes = useMemo(() => routeEdges({ positions: { ...positions, ...live }, edges: view.edges }), [positions, live, view.edges]);
  const focusId = hover ?? (selNode ? { node: selNode } : selEdge ? { edge: selEdge } : null);
  const focusSets = useMemo(() => {
    if (!focusId) return null;
    const ns = new Set<string>(); const es = new Set<string>();
    if (focusId.node) { ns.add(focusId.node); for (const e of view.edges) if (e.a.node === focusId.node || e.b.node === focusId.node) { es.add(e.id); ns.add(e.a.node); ns.add(e.b.node); } }
    else if (focusId.edge) { const e = view.edges.find((x) => x.id === focusId.edge); if (e) { es.add(e.id); ns.add(e.a.node); ns.add(e.b.node); } }
    return { ns, es };
  }, [focusId?.node, focusId?.edge, view.edges]); // eslint-disable-line react-hooks/exhaustive-deps
  const pathNodes = useMemo(() => new Set(found?.path ?? []), [found]);
  const pathEdges = useMemo(() => new Set((found?.pathEdges ?? []).map(([a, b]) => (a < b ? `${a}||${b}` : `${b}||${a}`))), [found]);
  const animate = !reducedMotion() && view.edges.length <= MAX_ANIMATED;

  const toggle = useCallback((key: string) => {
    setLayout((l) => ({ ...l, collapsed: l.collapsed.includes(key) ? l.collapsed.filter((k) => k !== key) : [...l.collapsed, key] }));
  }, [setLayout]);

  const nodes: Node[] = useMemo(() => view.nodes.map((n) => ({
    id: n.key, type: 'topo', position: positions[n.key] ?? { x: 0, y: 0 },
    // Taille initiale (w-44 ≈ 176 px) : sans elle React Flow garde le nœud en `visibility: hidden` tant que sa mesure n'est pas enregistrée (intermittent au démarrage d'une fenêtre).
    initialWidth: 176, initialHeight: 46,
    data: { node: n, selected: selNode === n.key, onPath: pathNodes.has(n.key), found: found?.node === n.key, collapsed: layout.collapsed.includes(n.key), onToggle: toggle, focus: focusSets ? (focusSets.ns.has(n.key) ? 'on' : 'off') : null } satisfies NodeData,
  })), [view.nodes, positions, selNode, pathNodes, found, layout.collapsed, toggle, focusSets]);
  // React Flow ne mesure parfois pas les nœuds ajoutés pendant l'ouverture de la fenêtre (arêtes et étiquettes absentes) : re-mesure explicite, tardive comprise.
  const nodeIds = useMemo(() => nodes.map((n) => n.id).join('|'), [nodes]);
  useEffect(() => {
    if (!nodeIds) return undefined;
    const ids = nodeIds.split('|');
    const timers = [0, 150, 600].map((ms) => setTimeout(() => updateInternals(ids), ms));
    return () => timers.forEach(clearTimeout);
  }, [nodeIds, updateInternals]);
  const edges: Edge[] = useMemo(() => view.edges.map((e) => ({
    id: e.id, source: e.a.node, target: e.b.node, type: 'link', selected: selEdge === e.id,
    data: { edge: e, onPath: pathEdges.has(e.id), animate, route: routes[e.id], focus: focusSets ? (focusSets.es.has(e.id) ? 'on' : 'off') : null },
  })), [view.edges, selEdge, pathEdges, animate, routes, focusSets]);

  useEffect(() => { if (found?.node) { const n = rf.getNode(found.node); if (n) void rf.fitView({ nodes: [{ id: found.node }], duration: 400, maxZoom: 1.4, padding: 0.6 }); } }, [found, rf, nodes.length]);

  const persist = useCallback(async (next: typeof layout) => { if (canWrite) await save(next); }, [canWrite, save]);
  const onDragStop = useCallback((_: unknown, n: Node) => {
    setDrag({});
    const savedPositions: Record<string, Pos> = { ...positions, ...layout.positions, [n.id]: { x: Math.round(n.position.x), y: Math.round(n.position.y), pinned: true } };
    const next = { ...layout, positions: savedPositions, layoutMode: 'custom' as LayoutMode };
    setLayout(next); setMode('custom'); void persist(next);
  }, [positions, layout, setLayout, persist]);
  const changeMode = (m: LayoutMode) => { setMode(m); if (canWrite && m !== layout.layoutMode) void persist({ ...layout, layoutMode: m }); };
  const recompute = async () => { await rebuild(); setMode(layout.layoutMode === 'custom' ? 'hierarchical' : null); setTimeout(() => void rf.fitView({ duration: 300 }), 50); };

  const onSearch = async (e: React.FormEvent) => {
    e.preventDefault(); if (!query.trim()) { setFound(null); setNotFound(false); return; }
    const r = await searchNode(query.trim()).catch(() => null);
    if (r?.found && r.node) { setFound({ node: r.node, path: r.path ?? [], pathEdges: r.pathEdges ?? [] }); setSelNode(r.node); setSelEdge(null); setNotFound(false); } else { setFound(null); setNotFound(true); }
  };

  const onNodeClick: NodeMouseHandler = (_, n) => { setSelNode(n.id); setSelEdge(null); };
  const selectedNode = graph?.nodes.find((n) => n.key === selNode) ?? null;
  const selectedEdge = graph?.edges.find((e) => e.id === selEdge) ?? null;
  return (
    <div className="flex h-full min-h-0 flex-col bg-hud-bg text-hud-text" data-testid="topo-workspace">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-hud-border bg-hud-surface-strong px-3 py-2" role="toolbar" aria-label={t('toolbar.label')}>
        <label className="flex items-center gap-1.5 text-xs text-hud-muted">{t('toolbar.layout')}
          <select className={`${inputClass} !w-auto !py-1 text-xs`} value={effMode} onChange={(e) => changeMode(e.target.value as LayoutMode)} data-testid="topo-layout">
            <option value="hierarchical">{t('layout.hierarchical')}</option>
            <option value="radial">{t('layout.radial')}</option>
            <option value="custom">{t('layout.custom')}</option>
          </select>
        </label>
        <Button onClick={() => void recompute()} disabled={!canWrite} data-testid="topo-rebuild">{t('toolbar.recompute')}</Button>
        <Toggle id="topo-toggle-virtual" disabled={filters.infraOnly} on={showVirtual} set={setShowVirtual} label={t('layers.virtual')} />
        <Toggle id="topo-toggle-wifi" on={showWifi} set={setShowWifi} label={t('layers.wifi')} />
        <Toggle id="topo-toggle-discovered" disabled={filters.infraOnly} on={showDiscovered} set={setShowDiscovered} label={t('layers.discovered')} />
        <Toggle id="topo-toggle-infra" on={filters.infraOnly} set={(v) => setFilter('infraOnly', v)} label={t('layers.infraOnly')} />
        <Toggle id="topo-toggle-hide-offline" on={filters.hideOffline} set={(v) => setFilter('hideOffline', v)} label={t('layers.hideOffline')} />
        <label className="flex items-center gap-1.5 text-xs text-hud-muted">{t('toolbar.vlan')}
          <select className={`${inputClass} !w-auto !py-1 text-xs`} value={vlan ?? ''} onChange={(e) => setVlan(e.target.value || null)} data-testid="topo-vlan">
            <option value="">{t('toolbar.allVlans')}</option>
            {(graph?.vlans ?? []).map((v) => <option key={v} value={v}>VLAN {v}</option>)}
          </select>
        </label>
        <form onSubmit={(e) => void onSearch(e)} className="ml-auto flex items-center gap-2" role="search">
          <input className={`${inputClass} !w-56 !py-1 text-xs`} value={query} onChange={(e) => { setQuery(e.target.value); setNotFound(false); }} placeholder={t('toolbar.searchPlaceholder')} aria-label={t('toolbar.search')} data-testid="topo-search" />
          {notFound && <span className="text-xs text-hud-warn" role="status">{t('toolbar.notFound')}</span>}
        </form>
      </div>
      {conflict && (
        <div className="flex items-center gap-3 border-b border-hud-warn bg-hud-surface px-3 py-1.5 text-xs text-hud-warn" role="alert" data-testid="topo-conflict">
          {t('layout.conflict')}<Button onClick={() => void reloadLayout()}>{t('layout.reload')}</Button>
        </div>
      )}
      {graph?.failedSources && graph.failedSources.length > 0 && <div className="border-b border-hud-border px-3 py-1 text-xs text-hud-warn" role="status">{t('sources.failed', { count: graph.failedSources.length })}</div>}
      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1" data-testid="topo-canvas">
          {error && <p className="absolute left-3 top-3 z-10 text-sm text-hud-danger" role="alert">{t('error.load')}</p>}
          {!loading && graph && graph.nodes.length === 0 && <p className="absolute inset-0 z-10 grid place-items-center text-sm text-hud-muted">{t('empty')}</p>}
          <ReactFlow
            nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView minZoom={0.1} maxZoom={2}
            nodesConnectable={false} onlyRenderVisibleElements={nodes.length > 150} proOptions={{ hideAttribution: true }}
            onNodeClick={onNodeClick} onEdgeClick={(_, e) => { setSelEdge(e.id); setSelNode(null); }} onPaneClick={() => { setSelNode(null); setSelEdge(null); }} onNodeDragStop={onDragStop}
            onNodeDrag={(_, n) => setDrag((d) => ({ ...d, [n.id]: { x: Math.round(n.position.x), y: Math.round(n.position.y) } }))}
            onNodeMouseEnter={(_, n) => setHover({ node: n.id })} onNodeMouseLeave={() => setHover(null)}
            onEdgeMouseEnter={(_, e) => setHover({ edge: e.id })} onEdgeMouseLeave={() => setHover(null)}
          >
            <Background variant={BackgroundVariant.Lines} gap={32} color="var(--hud-grid-line)" />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable className="!bg-hud-surface" maskColor="var(--hud-surface)" nodeColor="var(--hud-accent)" />
          </ReactFlow>
        </div>
        {(selectedNode || selectedEdge) && graph && <Inspector node={selectedNode} edge={selectedEdge} nodes={graph.nodes} edges={graph.edges} onClose={() => { setSelNode(null); setSelEdge(null); }} onImport={canWrite ? async (key) => { await importNode(key).catch(() => undefined); await rebuild(); void reloadLayout(); setSelNode(null); } : undefined} />}
      </div>
    </div>
  );
}

export default function Workspace(props: WorkspaceProps) {
  return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
}
