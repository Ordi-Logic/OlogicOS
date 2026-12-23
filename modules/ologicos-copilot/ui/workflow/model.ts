import type { Edge, Node } from '@xyflow/react';
import type { NodeType, WfEdge, WfNode, Workflow } from '../api';

// Modèle de l'éditeur : conversion graphe serveur ↔ ReactFlow et règles de connexion côté client (le serveur revalide tout).
export const NODE_TYPES: NodeType[] = ['input', 'intent', 'switch', 'multiswitch', 'specialist', 'tools', 'clarify', 'plan', 'executor', 'verify', 'guard', 'output'];
/** Phases : un lien ne revient jamais en arrière (miroir de `schema.js`). */
export const RANK: Record<NodeType, number> = { input: 0, intent: 1, switch: 2, multiswitch: 2, specialist: 2, tools: 2, clarify: 2, plan: 2, executor: 3, verify: 4, guard: 4, output: 5 };
/** Un seul exemplaire par workflow. */
export const SINGLETON = new Set<NodeType>(['input', 'intent', 'verify', 'guard', 'output']);
/** Nœuds obligatoires : non supprimables (au moins un exécuteur est exigé par le serveur, qui revalide). */
export const REQUIRED = new Set<NodeType>(['input', 'output']);
export const ICON: Record<NodeType, string> = { input: 'user', intent: 'radar', switch: 'activity', multiswitch: 'list', specialist: 'layers', tools: 'plug', clarify: 'user', plan: 'list', executor: 'cpu', verify: 'check', guard: 'shield', output: 'check' };
/** Types qu'on peut ajouter depuis la palette. */
export const PALETTE: NodeType[] = ['intent', 'switch', 'multiswitch', 'specialist', 'tools', 'clarify', 'plan', 'executor', 'verify', 'guard'];
export const MAX_NODES = 30;
export const MAX_EXECUTORS = 6;
export const MAX_CASES = 8;
export const MULTI_FIELDS = ['specialist', 'recipe', 'mode', 'role', 'action'] as const;
export const MAX_INTENT_PROMPT = 1000;
export const MAX_EXECUTOR_PROMPT = 2000;

export const SWITCH_FIELDS: Record<string, string[]> = { confidence: ['lt', 'gte'], recipe: ['eq', 'neq', 'exists'], specialist: ['eq', 'neq'], mode: ['eq', 'neq'], role: ['eq', 'neq'], fallback: ['eq'], action: ['eq', 'neq'] };
export const SWITCH_DEFAULT: Record<string, { op: string; value: string | number }> = {
  confidence: { op: 'lt', value: 0.5 }, recipe: { op: 'exists', value: '' }, specialist: { op: 'eq', value: 'general' },
  mode: { op: 'eq', value: 'readonly' }, role: { op: 'eq', value: 'viewer' }, fallback: { op: 'eq', value: 'true' }, action: { op: 'eq', value: 'change' },
};

export const defaultParams = (type: NodeType): Record<string, unknown> => {
  switch (type) {
    case 'intent': return { minConfidence: null, timeoutSec: null, systemPrompt: null };
    case 'multiswitch': return { field: 'specialist', cases: [{ id: 'c1', value: 'general' }] };
    case 'switch': return { field: 'confidence', ...SWITCH_DEFAULT.confidence };
    case 'specialist': return { mode: 'router', specialistId: null };
    case 'tools': return { keepSession: true, alwaysTools: [] };
    case 'executor': return { maxToolIterations: null, systemPrompt: null };
    case 'clarify': return { onAmbiguous: true, onMissing: true };
    case 'plan': return { minSteps: 2 };
    case 'verify': return { attempts: 3, delaySec: 3 };
    case 'guard': return { promiseGuard: true, failureGuard: true };
    default: return {};
  }
};

export interface Case { id: string; value: string }
/** Ports de sortie d'un nœud à plusieurs sorties (`null` : sortie unique). Miroir de `portsOf` côté serveur. */
export function portsOf(type: NodeType, params: Record<string, unknown>): string[] | null {
  if (type === 'switch') return ['then', 'else'];
  if (type === 'multiswitch') return [...((params.cases as Case[] | undefined) ?? []).map((c) => c.id), 'default'];
  return null;
}
/** Identifiant de cas libre (`c1`, `c2`…). */
export const freshCaseId = (cases: Case[]): string => { for (let i = 1; ; i += 1) { if (!cases.some((c) => c.id === `c${i}`)) return `c${i}`; } };
/** Hauteur d'un bloc : une rangée par sortie (les poignées sont réparties dessus). */
export const nodeHeight = (type: NodeType, params: Record<string, unknown>): number => { const p = portsOf(type, params); return Math.max(52, p ? 24 + p.length * 22 : 52); };

export interface FlowData extends Record<string, unknown> { type: NodeType; params: Record<string, unknown>; trace?: 'visited' | 'skipped' }
export type FlowNode = Node<FlowData>;

const edgeId = (e: WfEdge) => `${e.from}|${e.port ?? ''}|${e.to}`;

export function toFlow(wf: Workflow): { nodes: FlowNode[]; edges: Edge[] } {
  return {
    nodes: wf.nodes.map((n) => ({
      id: n.id, type: 'step', position: { x: n.pos?.x ?? 0, y: n.pos?.y ?? 0 }, deletable: !REQUIRED.has(n.type), data: { type: n.type, params: { ...n.params } },
    })),
    edges: wf.edges.map((e) => ({ id: edgeId(e), source: e.from, target: e.to, ...(e.port ? { sourceHandle: e.port } : {}) })),
  };
}

export function fromFlow(base: { id: string; name: string; description?: string }, nodes: FlowNode[], edges: Edge[]): Workflow {
  const wn: WfNode[] = nodes.map((n) => ({ id: n.id, type: n.data.type, params: n.data.params, pos: { x: Math.round(n.position.x), y: Math.round(n.position.y) } }));
  const we: WfEdge[] = edges.map((e) => {
    const src = nodes.find((n) => n.id === e.source);
    const ports = src ? portsOf(src.data.type, src.data.params) : null;
    const port = ports && e.sourceHandle && ports.includes(e.sourceHandle) ? e.sourceHandle : undefined;
    return { from: e.source, to: e.target, ...(port ? { port } : {}) };
  });
  return { id: base.id, name: base.name, ...(base.description ? { description: base.description } : {}), nodes: wn, edges: we };
}

/**
 * Parcours d'une exécution à blanc, dans l'ordre : l'entrée, les nœuds renvoyés par le serveur (jusqu'à l'exécuteur), puis la suite
 * unique (garde-fou, sortie) qui n'est pas simulée.
 */
export function tracedOrder(nodes: FlowNode[], edges: Edge[], path: string[]): string[] {
  const input = nodes.find((n) => n.data.type === 'input')?.id;
  const order = [...(input ? [input] : []), ...path];
  for (let cur = order.at(-1); cur && order.length <= nodes.length;) {
    if (nodes.find((n) => n.id === cur)?.data.type === 'output') break;
    const next = edges.find((e) => e.source === cur)?.target;
    if (!next || order.includes(next)) break;
    order.push(next); cur = next;
  }
  return order;
}

/** Identifiant libre (`^[A-Za-z0-9_-]{1,64}$`) pour un nouveau nœud. */
export function freshId(type: NodeType, taken: string[]): string {
  for (let i = 1; ; i += 1) { const id = `${type}-${i}`; if (!taken.includes(id)) return id; }
}

export const newWorkflowId = () => `flow-${Date.now().toString(36)}`;
