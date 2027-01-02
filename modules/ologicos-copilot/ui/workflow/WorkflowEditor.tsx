import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  addEdge, Background, BackgroundVariant, Controls, MarkerType, MiniMap, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow,
  type Connection, type Edge, type FinalConnectionState,
} from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { ApiError, Button, Icon, IconButton, inputClass, useInstances, useAction, useConfirm } from '@ologicos/sdk';
import { api, MODULE_ID, type NodeType, type Workflow, type WorkflowSummary, type WorkflowTrace } from '../api';
import { defaultParams, freshId, fromFlow, ICON, MAX_EXECUTORS, MAX_NODES, newWorkflowId, nodeHeight, PALETTE, portsOf, SINGLETON, toFlow, tracedOrder, type FlowData, type FlowNode } from './model';
import { autoLayout, freeSpot, linkProblem, NODE_W, problems } from './geometry';
import { portLabel, WorkflowNodeView } from './WorkflowNode';
import { NodeInspector } from './NodeInspector';
import { TracePanel } from './TracePanel';
import { RoutedEdge } from './RoutedEdge';
import { RouterTab } from './RouterTab';
import { EvalTab } from './EvalTab';
import { SpecialistsTab } from './SpecialistsTab';
import { RecipesTab } from './RecipesTab';
import { registerSpecialistNames } from '../specialistNames';

const nodeTypes = { step: WorkflowNodeView };
const edgeTypes = { routed: RoutedEdge };
const DND_MIME = 'application/x-ologicos-workflow-node';
const arrow = (color: string) => ({ type: MarkerType.ArrowClosed, color });
const EDGE_STYLE = { type: 'routed', style: { stroke: 'var(--hud-accent)' }, markerEnd: arrow('var(--hud-accent)') } as const;
const SPECIALISTS_FALLBACK = ['general'];
/** Position du canevas utilisable (le projeté d'un écran sans dimensions peut être NaN/Infinity). */
const finite = (p: { x: number; y: number }): p is { x: number; y: number } => Number.isFinite(p.x) && Number.isFinite(p.y);

function Canvas({ onClose, onLoadSpecialists }: { onClose: () => void; onLoadSpecialists?: (fn: () => Promise<void>) => void }) {
  const { confirm, dialog } = useConfirm();
  const { t } = useTranslation('mod:ologicos-copilot');
  const rf = useReactFlow();
  const canvasRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef<Map<string, { x: number; y: number }>>(new Map());
  const [list, setList] = useState<WorkflowSummary[]>([]);
  const [current, setCurrent] = useState<{ id: string; name: string; description?: string; builtin: boolean } | null>(null);
  const [published, setPublished] = useState(true);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errCode, setErrCode] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [specialists, setSpecialists] = useState<string[]>(SPECIALISTS_FALLBACK);
  const [toolNames, setToolNames] = useState<string[]>([]);
  const [trace, setTrace] = useState<WorkflowTrace | null>(null);
  const { data: instances = [] } = useInstances(MODULE_ID);
  const readOnly = !current || current.builtin;

  const act = useAction();
  const refresh = useCallback(async () => { const r = await api.workflows().catch(() => null); if (r) setList(r.workflows); return r?.workflows ?? []; }, []);
  const load = useCallback(async (id: string) => {
    const r = await api.workflow(id).catch(() => null);
    if (!r) { setErrCode('workflow_not_found'); setState('error'); return; }
    const f = toFlow(r.workflow);
    const es = f.edges.map((e) => ({ ...e, ...EDGE_STYLE }));
    // Les positions enregistrées sont respectées : seul un graphe sans positions (blocs empilés) est rangé à l'ouverture (affichage seulement).
    setNodes(problems(f.nodes, es).overlaps.size ? autoLayout(f.nodes, es) : f.nodes); setEdges(es);
    setCurrent({ id: r.workflow.id, name: r.workflow.name, description: r.workflow.description, builtin: r.builtin });
    setPublished(r.published); setTrace(null); setSelected(null); setDirty(false); setState('idle'); setErrCode(null); setHint(null); setConfirmDelete(false);
    setTimeout(() => { try { void rf.fitView({ padding: 0.15 }); } catch { /* canevas non monté */ } }, 50);
  }, [setNodes, setEdges, rf]);

  const loadSpecialists = useCallback(async () => {
    const r = await api.specialists().catch(() => null);
    if (r) { registerSpecialistNames(r.specialists); setSpecialists(r.specialists.filter((s) => s.enabled).map((s) => s.id)); }
  }, []);
  useEffect(() => {
    void refresh().then((l) => { void load(l[0]?.id ?? 'default'); });
    void loadSpecialists();
    void api.tools().then((r) => setToolNames(r.tools.map((x) => x.name))).catch(() => {});
  }, [refresh, load, loadSpecialists]);
  useEffect(() => { onLoadSpecialists?.(loadSpecialists); }, [onLoadSpecialists, loadSpecialists]);

  const touch = () => { setDirty(true); setState('idle'); setTrace(null); };

  // ── Liens : de gauche à droite, jamais sous un bloc ──────────────────────────────────────────────────────────
  const onConnect = useCallback((c: Connection) => {
    if (readOnly) return;
    const p = linkProblem(nodes, c);
    if (p) { setHint(`link.${p}`); return; }
    // Une seule sortie par nœud (par port pour les aiguillages) : le nouveau lien remplace l'ancien.
    setEdges((es) => addEdge({ ...c, ...EDGE_STYLE }, es.filter((e) => !(e.source === c.source && (e.sourceHandle ?? null) === (c.sourceHandle ?? null)))));
    setHint(null); touch();
  }, [nodes, readOnly, setEdges]);
  const isValidConnection = useCallback((c: Connection | Edge) => linkProblem(nodes, c) === null, [nodes]);
  const onConnectEnd = useCallback((_: unknown, st: FinalConnectionState) => {
    if (readOnly || !st.toNode || !st.fromNode || st.isValid !== false) return;
    const p = linkProblem(nodes, { source: st.fromNode.id, target: st.toNode.id, sourceHandle: st.fromHandle?.id });
    if (p) setHint(`link.${p}`);
  }, [nodes, readOnly]);

  // ── Déplacements : la position des blocs est libre, ce sont les liens qui s'ajustent (RoutedEdge contourne les blocs) ──
  const onNodeDragStop = useCallback((_: unknown, __: unknown, dragged: FlowNode[]) => {
    if (readOnly) return;
    setHint(null);
    if (dragged.some((d) => { const s = dragStart.current.get(d.id); return s && (s.x !== d.position.x || s.y !== d.position.y); })) touch();
  }, [readOnly]);
  const onNodeDragStart = useCallback((_: unknown, __: unknown, dragged: FlowNode[]) => {
    dragStart.current = new Map(dragged.map((d) => [d.id, { ...d.position }]));
  }, []);

  // ── Ajout de blocs : clic ou glisser-déposer depuis la palette ────────────────────────────────────────────────
  const present = new Set(nodes.map((n) => n.data.type));
  const execCount = nodes.filter((n) => n.data.type === 'executor').length;
  const canAdd = (type: NodeType) => !readOnly && nodes.length < MAX_NODES && !(SINGLETON.has(type) && present.has(type)) && !(type === 'executor' && execCount >= MAX_EXECUTORS);
  const addNode = (type: NodeType, at?: { x: number; y: number }) => {
    if (!canAdd(type)) return;
    const id = freshId(type, nodes.map((n) => n.id));
    const params = defaultParams(type); const h = nodeHeight(type, params);
    let desired = at;
    if (!desired) {
      try { const b = canvasRef.current?.getBoundingClientRect(); const p = rf.screenToFlowPosition({ x: (b?.left ?? 0) + (b?.width ?? 0) / 2, y: (b?.top ?? 0) + (b?.height ?? 0) / 2 }); desired = { x: p.x - NODE_W / 2, y: p.y - h / 2 }; } catch { /* repli ci-dessous */ }
      if (!desired || !finite(desired)) desired = { x: 40, y: 140 };
    }
    setNodes((ns) => [...ns, { id, type: 'step', position: freeSpot(ns, edges, desired!, h), deletable: true, data: { type, params } }]);
    setSelected(id); setHint(null); touch();
  };
  const onDragOver = (e: DragEvent) => { if (!readOnly && e.dataTransfer?.types?.includes(DND_MIME)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } };
  const onDrop = (e: DragEvent) => {
    const type = e.dataTransfer?.getData(DND_MIME) as NodeType | undefined;
    if (readOnly || !type || !PALETTE.includes(type)) return;
    e.preventDefault();
    let at: { x: number; y: number } | undefined;
    try { const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }); const h = nodeHeight(type, defaultParams(type)); at = { x: p.x - NODE_W / 2, y: p.y - h / 2 }; } catch { at = undefined; }
    addNode(type, at && finite(at) ? at : undefined);
  };

  const patchParams = (id: string, params: Record<string, unknown>) => {
    const node = nodes.find((n) => n.id === id);
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, params } } : n)));
    // Les liens d'un port supprimé (cas retiré, champ changé) disparaissent avec lui.
    const ports = node ? portsOf(node.data.type, params) : null;
    if (ports) setEdges((es) => es.filter((e) => e.source !== id || (!!e.sourceHandle && ports.includes(e.sourceHandle))));
    touch();
  };
  const layout = () => {
    if (readOnly) return;
    setNodes((ns) => autoLayout(ns, edges)); setHint(null); touch();
    setTimeout(() => { try { void rf.fitView({ padding: 0.15, duration: 200 }); } catch { /* canevas non monté */ } }, 50);
  };

  const sel = nodes.find((n) => n.id === selected) ?? null;
  const prob = useMemo(() => problems(nodes, edges), [nodes, edges]);
  // Exécution à blanc : surcouche d'affichage uniquement (n'altère ni le graphe ni l'état « modifié »).
  const order = useMemo(() => (trace ? tracedOrder(nodes, edges, trace.path) : null), [trace, nodes, edges]);
  const shownNodes = useMemo(() => (order ? nodes.map((n) => ({ ...n, data: { ...n.data, trace: order.includes(n.id) ? 'visited' as const : 'skipped' as const } })) : nodes), [nodes, order]);
  const shownEdges = useMemo(() => edges.map((e) => {
    const src = nodes.find((n) => n.id === e.source);
    const label = src && e.sourceHandle ? portLabel(src.data, e.sourceHandle, t) : undefined;
    const taken = order ? order.some((id, i) => id === e.source && order[i + 1] === e.target) : null;
    const style = prob.edges.has(e.id) ? { stroke: 'var(--hud-warn)', strokeDasharray: '6 4' }
      : taken === null ? undefined : taken ? { stroke: 'var(--hud-primary)', strokeWidth: 2 } : { stroke: 'var(--hud-accent)', opacity: 0.25 };
    return { ...e, ...(label ? { label } : {}), ...(style ? { style } : {}), ...(prob.edges.has(e.id) ? { markerEnd: arrow('var(--hud-warn)') } : {}), ...(taken ? { animated: true } : {}) };
  }), [edges, nodes, order, prob, t]);
  const buildGraph = (): Workflow | null => (current ? fromFlow(current, nodes, edges) : null);
  const labelOf = (id: string) => { const n = nodes.find((x) => x.id === id); return n ? t(`workflow.nodes.${n.data.type}.name`) : id; };

  const save = async () => {
    if (!current || readOnly) return;
    setState('saving'); setErrCode(null);
    try {
      const r = await api.saveWorkflow(current.id, fromFlow(current, nodes, edges), published);
      setCurrent({ ...current, name: r.workflow.name }); setDirty(false); setState('saved'); void refresh();
    } catch (e) { setErrCode(e instanceof ApiError ? e.message : 'error'); setState('error'); }
  };
  const duplicate = () => {
    if (!current) return;
    // Copie locale non enregistrée : l'utilisateur ajuste puis enregistre (le serveur crée alors le workflow).
    setCurrent({ id: newWorkflowId(), name: t('workflow.copyOf', { name: current.name }), builtin: false });
    setPublished(true); setDirty(true); setState('idle'); setErrCode(null); setConfirmDelete(false); setTrace(null);
  };
  const remove = async () => {
    if (!current || current.builtin) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    await act.run(() => api.removeWorkflow(current.id), { success: true });
    const l = await refresh(); await load(l[0]?.id ?? 'default');
  };
  const choose = async (id: string) => { if (dirty && !(await confirm({ message: t('workflow.discard'), danger: true }))) return; void load(id); };
  const inList = !!current && list.some((w) => w.id === current.id);

  return (
    <div className="flex h-full min-h-0 flex-col text-hud-text" data-testid="workflow-editor">
      <div className="flex flex-wrap items-center gap-2 border-b border-hud-border px-3 py-2">
        <h2 className="mr-2 text-sm font-semibold">{t('workflow.title')}</h2>
        <select className={`${inputClass} !w-auto`} aria-label={t('workflow.list')} value={inList ? current?.id : ''} onChange={(e) => choose(e.target.value)}>
          {!inList && <option value="">{t('workflow.unsaved')}</option>}
          {list.map((w) => <option key={w.id} value={w.id}>{w.builtin ? t('workflow.builtinName') : w.name}{w.published ? '' : ` (${t('workflow.draft')})`}</option>)}
        </select>
        {current && !current.builtin && (
          <input className={`${inputClass} !w-48`} aria-label={t('workflow.name')} maxLength={80} value={current.name} onChange={(e) => { setCurrent({ ...current, name: e.target.value }); touch(); }} />
        )}
        {current && !current.builtin && <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={published} onChange={(e) => { setPublished(e.target.checked); touch(); }} />{t('workflow.published')}</label>}
        <div className="ml-auto flex items-center gap-2">
          {state === 'saved' && <span role="status" className="text-xs text-hud-ok">{t('workflow.saved')}</span>}
          {!readOnly && <Button type="button" onClick={layout}>{t('workflow.autoLayout')}</Button>}
          <Button type="button" onClick={duplicate}>{t('workflow.duplicate')}</Button>
          {current && !current.builtin && inList && <Button type="button" onClick={() => void remove()}>{confirmDelete ? t('workflow.confirmDelete') : t('workflow.delete')}</Button>}
          {!readOnly && <Button type="button" variant="primary" disabled={!dirty || state === 'saving'} onClick={() => void save()}>{state === 'saving' ? t('workflow.saving') : t('workflow.save')}</Button>}
          <IconButton icon="x" label={t('workflow.close')} onClick={onClose} />
        </div>
      </div>
      {state === 'error' && <p role="alert" className="border-b border-hud-border px-3 py-1 text-xs text-hud-danger">{t(`workflow.errors.${errCode}`, { defaultValue: t('workflow.errors.error') })}</p>}
      {hint && <p role="status" data-testid="wf-hint" className="border-b border-hud-border px-3 py-1 text-xs text-hud-warn">{t(`workflow.hints.${hint}`)}</p>}
      {!readOnly && prob.edges.size > 0 && <p role="status" data-testid="wf-problems" className="border-b border-hud-border px-3 py-1 text-xs text-hud-warn">{t('workflow.problems')}</p>}
      {current?.builtin && <p className="border-b border-hud-border px-3 py-1 text-xs text-hud-muted" data-testid="wf-builtin-note">{t('workflow.builtinNote')}</p>}

      <div className="flex min-h-0 flex-1">
        {!readOnly && (
          <div className="flex w-40 shrink-0 flex-col gap-1 overflow-y-auto border-r border-hud-border p-2" role="toolbar" aria-label={t('workflow.palette')}>
            <span className="hud-label">{t('workflow.palette')}</span>
            {PALETTE.map((type) => (
              <button
                key={type} type="button" disabled={!canAdd(type)} onClick={() => addNode(type)} data-testid={`wf-add-${type}`} title={t(`workflow.nodes.${type}.desc`)}
                draggable={canAdd(type)} onDragStart={(e) => { e.dataTransfer.setData(DND_MIME, type); e.dataTransfer.effectAllowed = 'move'; }}
                className="flex cursor-grab items-center gap-1.5 rounded-md border border-hud-border bg-hud-surface/70 px-2 py-1 text-left text-xs hover:border-hud-accent disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Icon name={ICON[type]} size={13} /><span className="truncate">{t(`workflow.nodes.${type}.name`)}</span>
              </button>
            ))}
            <p className="mt-2 text-[10px] text-hud-muted">{t('workflow.help')}</p>
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={canvasRef} className="min-h-0 flex-1" data-testid="wf-canvas" onDragOver={onDragOver} onDrop={onDrop}>
            <ReactFlow
              nodes={shownNodes} edges={shownEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView minZoom={0.2} maxZoom={1.5} proOptions={{ hideAttribution: true }}
              nodesConnectable={!readOnly} nodesDraggable={!readOnly} edgesFocusable={!readOnly} deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}
              onNodesChange={(c) => { onNodesChange(c); if (!readOnly && [...c].some((x) => x.type === 'remove')) touch(); }}
              onEdgesChange={(c) => { onEdgesChange(c); if (!readOnly && [...c].some((x) => x.type === 'remove')) touch(); }}
              onConnect={onConnect} onConnectEnd={onConnectEnd} isValidConnection={isValidConnection} defaultEdgeOptions={EDGE_STYLE}
              onNodeDragStart={onNodeDragStart} onNodeDragStop={onNodeDragStop}
              onNodeClick={(_, n) => setSelected(n.id)} onPaneClick={() => setSelected(null)}
            >
              <Background variant={BackgroundVariant.Lines} gap={32} color="var(--hud-grid-line)" />
              <Controls showInteractive={false} />
              <MiniMap pannable zoomable className="!bg-hud-surface" maskColor="var(--hud-surface)" nodeColor="var(--hud-accent)" />
            </ReactFlow>
          </div>
          {current && <TracePanel instances={instances.map((i) => ({ id: i.id, name: i.name, enabled: i.enabled }))} build={buildGraph} result={trace} onResult={setTrace} labelOf={labelOf} pathIds={trace ? [nodes.find((n) => n.data.type === 'input')?.id ?? '', ...trace.path].filter(Boolean) : []} />}
        </div>
        <aside className="w-64 shrink-0 overflow-y-auto border-l border-hud-border p-3" aria-label={t('workflow.properties')}>
          {sel
            ? <NodeInspector nodeId={sel.id} data={sel.data as FlowData} readOnly={readOnly} specialists={specialists} toolNames={toolNames} onChange={(p) => patchParams(sel.id, p)} />
            : <p className="text-xs text-hud-muted">{t('workflow.selectNode')}</p>}
        </aside>
      </div>
      {dialog}
    </div>
  );
}

type Tab = 'workflow' | 'router' | 'specialists' | 'recipes' | 'eval';

/** Éditeur de workflows de raisonnement (administrateur) : onglets Workflow (canevas Node-RED), Routeur d'intention, Spécialistes et Recettes. */
export function WorkflowEditor({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('mod:ologicos-copilot');
  const [tab, setTab] = useState<Tab>('workflow');
  const [reloadSpecs, setReloadSpecs] = useState<(() => Promise<void>) | null>(null);
  const tabs: Tab[] = ['workflow', 'router', 'specialists', 'recipes', 'eval'];
  const registerReload = useCallback((fn: () => Promise<void>) => setReloadSpecs(() => fn), []);
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="workflow-editor-tabs">
      <div role="tablist" aria-label={t('workflow.tabs.label')} className="flex gap-1 border-b border-hud-border px-3 pt-2">
        {tabs.map((k) => (
          <button key={k} type="button" role="tab" id={`wf-tab-${k}`} aria-selected={tab === k} aria-controls={`wf-panel-${k}`} data-testid={`wf-tab-${k}`}
            onClick={() => { setTab(k); if (k === 'workflow') void reloadSpecs?.(); }}
            className={`rounded-t-md border border-b-0 px-3 py-1 text-xs ${tab === k ? 'border-hud-accent bg-hud-surface text-hud-primary' : 'border-hud-border text-hud-muted hover:text-hud-primary'}`}>
            {t(`workflow.tabs.${k}`)}
          </button>
        ))}
      </div>
      {/* Le canevas reste monté (travail non enregistré conservé) ; les autres onglets sont montés à la demande. */}
      <div role="tabpanel" id="wf-panel-workflow" aria-labelledby="wf-tab-workflow" hidden={tab !== 'workflow'} className="min-h-0 flex-1">
        <ReactFlowProvider><Canvas onClose={onClose} onLoadSpecialists={registerReload} /></ReactFlowProvider>
      </div>
      {tab === 'router' && <div role="tabpanel" id="wf-panel-router" aria-labelledby="wf-tab-router" className="flex min-h-0 flex-1 flex-col overflow-y-auto"><RouterTab /></div>}
      {tab === 'specialists' && <div role="tabpanel" id="wf-panel-specialists" aria-labelledby="wf-tab-specialists" className="flex min-h-0 flex-1 flex-col"><SpecialistsTab onChanged={() => void reloadSpecs?.()} /></div>}
      {tab === 'eval' && <div role="tabpanel" id="wf-panel-eval" aria-labelledby="wf-tab-eval" className="flex min-h-0 flex-1 flex-col overflow-y-auto"><EvalTab /></div>}
      {tab === 'recipes' && <div role="tabpanel" id="wf-panel-recipes" aria-labelledby="wf-tab-recipes" className="flex min-h-0 flex-1 flex-col"><RecipesTab /></div>}
    </div>
  );
}
