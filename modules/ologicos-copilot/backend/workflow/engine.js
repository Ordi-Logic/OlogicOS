import { MAX_NODES } from './schema.js';

// Moteur : un workflow DÉJÀ validé (`validateWorkflow`) est parcouru nœud par nœud. Il ne produit que des DÉCISIONS
// (spécialiste imposé, outils à ajouter, gestion de la session) ; l'exécuteur, les approbations, le RBAC et l'audit restent ceux de `agent.js`.

/** Réglages statiques du workflow, connus avant tout appel au modèle. */
export function workflowSettings(wf) {
  const of = (t) => wf.nodes.find((n) => n.type === t);
  const routing = !!of('intent');
  // Sans routeur, un seul chemin existe donc un seul exécuteur ; avec routeur, l'exécuteur dépend du chemin (`planRouting`).
  return { routing, executor: routing ? null : of('executor')?.params ?? null, promiseGuard: of('guard')?.params.promiseGuard === true };
}

const factOf = (field, { route, facts }) => {
  switch (field) {
    case 'confidence': return route?.confidence ?? 0;
    case 'recipe': return route?.recipeId ?? '';
    case 'specialist': return route?.specialistId ?? '';
    case 'fallback': return route?.fallback ? 'true' : 'false';
    default: return facts?.[field] ?? '';
  }
};

/** Aiguillage multiple : id du premier cas dont la valeur égale la donnée testée, sinon `default`. */
export function evalCases({ field, cases }, ctx) {
  const v = String(factOf(field, ctx));
  return cases.find((c) => c.value === v)?.id ?? 'default';
}

/** Évalue la règle d'un nœud `switch` : vrai → port `then`, faux → port `else`. */
export function evalRule({ field, op, value }, ctx) {
  const v = factOf(field, ctx);
  switch (op) {
    case 'lt': return Number(v) < value;
    case 'gte': return Number(v) >= value;
    case 'eq': return String(v) === value;
    case 'neq': return String(v) !== value;
    case 'exists': return !!v;
    default: return false;
  }
}

/**
 * Parcourt le graphe de l'entrée à l'exécuteur.
 * @param runIntent (params) → Promise<route> : appelé au nœud `intent` (ne lève que sur annulation).
 * @returns { route, specialistId: string|null (imposé), keepSession, alwaysTools, executor: params de l'exécuteur atteint, path: string[] }
 */
export async function planRouting(wf, { facts = {}, runIntent }) {
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  const next = (id, port) => byId.get(wf.edges.find((e) => e.from === id && (port === undefined || e.port === port))?.to);
  const plan = { route: null, specialistId: null, keepSession: true, alwaysTools: [], executor: null, path: [] };
  let node = next(wf.nodes.find((n) => n.type === 'input').id);
  for (let i = 0; node && i < MAX_NODES; i += 1) {
    plan.path.push(node.id);
    if (node.type === 'executor') { plan.executor = node.params; return plan; }
    if (node.type === 'intent') plan.route = await runIntent(node.params);
    else if (node.type === 'specialist' && node.params.mode === 'fixed') plan.specialistId = node.params.specialistId;
    else if (node.type === 'tools') { plan.keepSession = node.params.keepSession; plan.alwaysTools = [...new Set([...plan.alwaysTools, ...node.params.alwaysTools])]; }
    const at = { route: plan.route, facts };
    node = next(node.id, node.type === 'switch' ? (evalRule(node.params, at) ? 'then' : 'else') : node.type === 'multiswitch' ? evalCases(node.params, at) : undefined);
  }
  return plan;
}
