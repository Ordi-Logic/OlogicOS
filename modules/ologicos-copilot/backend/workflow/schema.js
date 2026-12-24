import { ID, TOOL_NAME } from '../validate.js';

// Workflow de raisonnement du Co-Pilote : graphe JSON { id, name, description?, nodes[], edges[] } validé STRICTEMENT.
// Un workflow ne peut que choisir / restreindre / enchaîner : il n'élargit jamais le catalogue autorisé (RBAC, politique,
// mode lecture seule) et ne touche ni aux approbations humaines ni à l'audit. Toute valeur hors bornes est refusée ou ramenée aux bornes.
export const BUILTIN_ID = 'default';
export const MAX_NODES = 30;
export const MAX_EDGES = 60;
export const MAX_WORKFLOWS = 20;
export const MAX_ALWAYS_TOOLS = 8;
export const MAX_EXECUTORS = 6;
export const MAX_CASES = 8;
export const MAX_INTENT_PROMPT = 1000;
export const MAX_EXECUTOR_PROMPT = 2000;

// Phases : un lien ne peut jamais revenir en arrière (input → intent → {switch, specialist, tools} → executor → guard → output).
const RANK = { input: 0, intent: 1, switch: 2, multiswitch: 2, specialist: 2, tools: 2, clarify: 2, plan: 2, executor: 3, verify: 4, guard: 4, output: 5 };
export const NODE_TYPES = Object.freeze(Object.keys(RANK));
const SWITCH_FIELDS = { confidence: ['lt', 'gte'], recipe: ['eq', 'neq', 'exists'], specialist: ['eq', 'neq'], mode: ['eq', 'neq'], role: ['eq', 'neq'], fallback: ['eq'], action: ['eq', 'neq'] };
const MULTI_FIELDS = ['specialist', 'recipe', 'mode', 'role', 'action'];
const CASE_ID = /^[a-z0-9]{1,8}$/;
// Valeur testée : un id de recette peut être qualifié (`<module>.<recette>`, `custom.<id>`) : un seul point autorisé, jamais pour les autres champs.
const RECIPE_REF = /^[A-Za-z0-9_-]{1,64}(\.[A-Za-z0-9_-]{1,64})?$/;
const valueOk = (field, v) => typeof v === 'string' && (field === 'recipe' ? RECIPE_REF : ID).test(v);

/** Ports de sortie d'un nœud à plusieurs sorties (`null` : sortie unique). Un lien d'un tel nœud porte toujours son `port`. */
export const portsOf = (n) => (n.type === 'switch' ? ['then', 'else'] : n.type === 'multiswitch' ? [...n.params.cases.map((c) => c.id), 'default'] : null);

/** Texte libre (directives de l'auteur du workflow) : vide → null ; trop long → NaN (refusé, jamais tronqué). */
const prompt = (v, max) => {
  if (v === null || v === undefined || v === '') return null;
  return typeof v === 'string' && v.trim().length <= max ? (v.trim() || null) : NaN;
};

const num = (v, lo, hi) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : NaN));

const flags = (p, keys) => keys.every((k) => p[k] === undefined || typeof p[k] === 'boolean');

/** Paramètres normalisés par type de nœud ; retourne `null` si invalides. `null` pour un nombre = « hériter de la configuration d'instance ». */
const PARAMS = {
  input: () => ({}),
  output: () => ({}),
  intent: (p) => {
    const minConfidence = num(p.minConfidence, 0, 1); const timeoutSec = num(p.timeoutSec, 3, 120); const systemPrompt = prompt(p.systemPrompt, MAX_INTENT_PROMPT);
    return Number.isNaN(minConfidence) || Number.isNaN(timeoutSec) || Number.isNaN(systemPrompt) ? null : { minConfidence, timeoutSec, systemPrompt };
  },
  multiswitch: (p) => {
    if (!MULTI_FIELDS.includes(p.field) || !Array.isArray(p.cases) || p.cases.length < 1 || p.cases.length > MAX_CASES) return null;
    const ids = new Set(); const values = new Set(); const cases = [];
    for (const c of p.cases) {
      if (!c || typeof c.id !== 'string' || !CASE_ID.test(c.id) || c.id === 'default' || ids.has(c.id) || !valueOk(p.field, c.value) || values.has(c.value)) return null;
      ids.add(c.id); values.add(c.value); cases.push({ id: c.id, value: c.value });
    }
    return { field: p.field, cases };
  },
  switch: (p) => {
    const ops = SWITCH_FIELDS[p.field];
    if (!ops || !ops.includes(p.op)) return null;
    if (p.field === 'confidence') { const v = num(p.value, 0, 1); return v === null || Number.isNaN(v) ? null : { field: 'confidence', op: p.op, value: v }; }
    if (p.op === 'exists') return { field: p.field, op: 'exists', value: '' };
    if (p.field === 'fallback') return p.value === 'true' || p.value === 'false' ? { field: 'fallback', op: 'eq', value: p.value } : null;
    return valueOk(p.field, p.value) ? { field: p.field, op: p.op, value: p.value } : null;
  },
  specialist: (p) => {
    if (p.mode === 'router' || p.mode === undefined) return { mode: 'router', specialistId: null };
    return p.mode === 'fixed' && typeof p.specialistId === 'string' && ID.test(p.specialistId) ? { mode: 'fixed', specialistId: p.specialistId } : null;
  },
  tools: (p) => {
    const always = p.alwaysTools ?? [];
    if (!Array.isArray(always) || always.length > MAX_ALWAYS_TOOLS || !always.every((n) => typeof n === 'string' && TOOL_NAME.test(n))) return null;
    if (p.keepSession !== undefined && typeof p.keepSession !== 'boolean') return null;
    return { keepSession: p.keepSession !== false, alwaysTools: [...new Set(always)] };
  },
  executor: (p) => {
    const m = num(p.maxToolIterations, 1, 20); const systemPrompt = prompt(p.systemPrompt, MAX_EXECUTOR_PROMPT);
    return Number.isNaN(m) || Number.isNaN(systemPrompt) ? null : { maxToolIterations: m, systemPrompt };
  },
  clarify: (p) => (flags(p, ['onAmbiguous', 'onMissing']) ? { onAmbiguous: p.onAmbiguous !== false, onMissing: p.onMissing !== false } : null),
  plan: (p) => {
    const n = num(p.minSteps, 2, 8);
    return Number.isNaN(n) || (n !== null && !Number.isInteger(n)) ? null : { minSteps: n ?? 2 };
  },
  verify: (p) => {
    const attempts = num(p.attempts, 1, 5); const delaySec = num(p.delaySec, 0, 15);
    return Number.isNaN(attempts) || Number.isNaN(delaySec) ? null : { attempts: Math.round(attempts ?? 3), delaySec: delaySec ?? 3 };
  },
  guard: (p) => (flags(p, ['promiseGuard', 'failureGuard']) ? { promiseGuard: p.promiseGuard !== false, failureGuard: p.failureGuard !== false } : null),
};

/** Workflow intégré : routeur → spécialiste → outils → clarification (cible ambiguë seulement) → exécuteur → garde-fou. */
export const DEFAULT_WORKFLOW = Object.freeze({
  id: BUILTIN_ID, name: 'Default', description: '',
  nodes: [
    { id: 'in', type: 'input', params: {}, pos: { x: 0, y: 0 } },
    { id: 'intent', type: 'intent', params: { minConfidence: null, timeoutSec: null, systemPrompt: null }, pos: { x: 220, y: 0 } },
    { id: 'specialist', type: 'specialist', params: { mode: 'router', specialistId: null }, pos: { x: 440, y: 0 } },
    { id: 'tools', type: 'tools', params: { keepSession: true, alwaysTools: [] }, pos: { x: 660, y: 0 } },
    { id: 'clarify', type: 'clarify', params: { onAmbiguous: true, onMissing: false }, pos: { x: 880, y: 0 } },
    { id: 'exec', type: 'executor', params: { maxToolIterations: null, systemPrompt: null }, pos: { x: 1100, y: 0 } },
    { id: 'guard', type: 'guard', params: { promiseGuard: true, failureGuard: true }, pos: { x: 1320, y: 0 } },
    { id: 'out', type: 'output', params: {}, pos: { x: 1540, y: 0 } },
  ],
  edges: [['in', 'intent'], ['intent', 'specialist'], ['specialist', 'tools'], ['tools', 'clarify'], ['clarify', 'exec'], ['exec', 'guard'], ['guard', 'out']].map(([from, to]) => ({ from, to })),
});

const pos = (p) => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: Math.max(-1e5, Math.min(1e5, p.x)), y: Math.max(-1e5, Math.min(1e5, p.y)) } : { x: 0, y: 0 });

/** → `{ workflow }` normalisé, ou `{ error: '<code>' }`. N'altère jamais l'entrée. */
export function validateWorkflow(raw) {
  const bad = (error) => ({ error });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('invalid_workflow');
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) return bad('invalid_id');
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 80) return bad('invalid_name');
  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 300) : '';
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return bad('invalid_workflow');
  if (raw.nodes.length > MAX_NODES) return bad('too_many_nodes');
  if (raw.edges.length > MAX_EDGES) return bad('too_many_edges');

  const nodes = []; const byId = new Map();
  for (const n of raw.nodes) {
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !ID.test(n.id) || byId.has(n.id)) return bad('invalid_node');
    if (!NODE_TYPES.includes(n.type)) return bad('unknown_node_type');
    const params = PARAMS[n.type](n.params && typeof n.params === 'object' && !Array.isArray(n.params) ? n.params : {});
    if (!params) return bad('invalid_params');
    const node = { id: n.id, type: n.type, params, pos: pos(n.pos) };
    nodes.push(node); byId.set(n.id, node);
  }
  const count = (t) => nodes.filter((n) => n.type === t).length;
  if (count('input') !== 1 || count('executor') < 1 || count('executor') > MAX_EXECUTORS || count('output') !== 1 || count('intent') > 1 || count('guard') > 1 || count('verify') > 1) return bad('invalid_structure');
  if (!count('intent') && nodes.some((n) => RANK[n.type] === 2)) return bad('requires_intent');

  const edges = []; const seen = new Set(); const out = new Map(nodes.map((n) => [n.id, []]));
  for (const e of raw.edges) {
    if (!e || typeof e !== 'object' || !byId.has(e.from) || !byId.has(e.to) || e.from === e.to) return bad('invalid_edge');
    const from = byId.get(e.from); const to = byId.get(e.to);
    if (RANK[to.type] < RANK[from.type] || to.type === 'input' || from.type === 'output') return bad('invalid_edge');
    if (from.type === 'executor' && to.type === 'executor') return bad('invalid_edge'); // un seul exécuteur par chemin
    const ports = portsOf(from);
    const port = ports ? e.port : undefined;
    if (ports ? !ports.includes(port) : e.port !== undefined && e.port !== null) return bad('invalid_edge');
    const key = `${e.from}|${port ?? ''}|${e.to}`;
    if (seen.has(key)) return bad('invalid_edge');
    seen.add(key);
    const edge = { from: e.from, to: e.to, ...(port ? { port } : {}) };
    edges.push(edge); out.get(e.from).push(edge);
  }
  for (const n of nodes) {
    const o = out.get(n.id);
    const ports = portsOf(n);
    if (n.type === 'output' ? o.length !== 0 : ports ? o.length !== ports.length || new Set(o.map((e) => e.port)).size !== ports.length : o.length !== 1) return bad('invalid_edges');
  }
  const input = nodes.find((n) => n.type === 'input');
  const intent = nodes.find((n) => n.type === 'intent');
  if (intent && out.get(input.id)[0].to !== intent.id) return bad('invalid_structure'); // le routeur ouvre toujours le graphe
  if (edges.some((e) => e.to === input.id)) return bad('invalid_edge');

  // Aucun cycle ; tout nœud est atteignable ; tout chemin traverse l'exécuteur.
  const state = new Map();
  const cyclic = (id) => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const e of out.get(id)) if (cyclic(e.to)) return true;
    state.set(id, 2);
    return false;
  };
  if (cyclic(input.id)) return bad('cycle');
  if (nodes.some((n) => !state.has(n.id))) return bad('unreachable_node');
  const execIds = new Set(nodes.filter((n) => n.type === 'executor').map((n) => n.id)); const outNode = nodes.find((n) => n.type === 'output');
  const reach = (id, skip, hit = new Set()) => { if (skip.has(id) || hit.has(id)) return hit; hit.add(id); for (const e of out.get(id)) reach(e.to, skip, hit); return hit; };
  if (reach(input.id, execIds).has(outNode.id)) return bad('executor_bypassed'); // tout chemin traverse un exécuteur

  return { workflow: { id: raw.id, name, description, nodes, edges } };
}
