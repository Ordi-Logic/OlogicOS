/**
 * Placement multi-nœuds d'une instance (cluster). Fonctions pures, partagées par le service d'instances, le coordinateur,
 * le scheduler et les passerelles satellites.
 *
 * `placement = { mode: 'single'|'failover'|'replicated', nodes: [string|null], failback, graceSeconds }`
 *  - `nodes` : identifiants de nœuds par ordre de priorité ; `null` = maître.
 *  - `satelliteId` (champ historique) reste le nœud actif / de référence : tout le code qui le lit continue de fonctionner.
 */
export const MODES = Object.freeze(['single', 'failover', 'replicated']);
export const MAX_NODES = 10;
export const DEFAULT_GRACE_SECONDS = 30;
export const MIN_GRACE_SECONDS = 5;
export const MAX_GRACE_SECONDS = 3600;

const nodeKey = (n) => (n === null || n === undefined || n === '' ? null : String(n));

/** Placement effectif d'une instance (sans `placement` stocké : mono-nœud d'après `satelliteId`). */
export function placementOf(inst) {
  const p = inst?.placement;
  if (!p || !Array.isArray(p.nodes) || p.nodes.length === 0) {
    return { mode: 'single', nodes: [nodeKey(inst?.satelliteId)], failback: false, graceSeconds: DEFAULT_GRACE_SECONDS };
  }
  return {
    mode: MODES.includes(p.mode) ? p.mode : 'single',
    nodes: p.nodes.map(nodeKey),
    failback: p.failback === true,
    graceSeconds: Number.isInteger(p.graceSeconds) ? p.graceSeconds : DEFAULT_GRACE_SECONDS,
  };
}

/** Nœuds (null = maître) qui portent l'instance. */
export const nodesOf = (inst) => placementOf(inst).nodes;

/** Satellites (hors maître) qui portent l'instance. */
export const satelliteNodesOf = (inst) => nodesOf(inst).filter((n) => n !== null);

/** Satellites (hors maître) sur lesquels l'instance s'exécute maintenant. Source unique de « qui héberge quoi » pour les passerelles. */
export const executionSatellites = (inst) => executionNodes(inst).filter((n) => n !== null);

/** Le nœud `node` (null = maître) porte-t-il l'instance ? Si le mode est `failover`, seul le nœud actif l'exécute. */
export function isHostedOn(inst, node, { activeOnly = false } = {}) {
  const key = nodeKey(node);
  const p = placementOf(inst);
  if (!p.nodes.includes(key)) return false;
  if (activeOnly && p.mode === 'failover') return nodeKey(inst.satelliteId) === key;
  return true;
}

/** Nœuds sur lesquels l'instance s'exécute maintenant : réplication = tous, sinon le seul nœud actif. */
export function executionNodes(inst) {
  const p = placementOf(inst);
  if (p.mode === 'replicated') return p.nodes;
  return [nodeKey(inst?.satelliteId)];
}

/**
 * Valide et normalise un `placement` reçu d'un client. `resolveNode(id)` → true si le satellite existe et n'est pas révoqué (async).
 * Retourne `{ placement, error }` ; `error` = code générique.
 */
export async function normalizePlacement(input, { modes = ['single'], resolveNode }) {
  if (input === null || input === undefined) return { placement: null, error: null };
  if (typeof input !== 'object' || Array.isArray(input)) return { placement: null, error: 'PLACEMENT_INVALID' };
  const mode = input.mode ?? 'single';
  if (!MODES.includes(mode)) return { placement: null, error: 'PLACEMENT_INVALID' };
  if (!modes.includes(mode)) return { placement: null, error: 'PLACEMENT_MODE_UNSUPPORTED' };
  if (!Array.isArray(input.nodes) || input.nodes.length === 0 || input.nodes.length > MAX_NODES) return { placement: null, error: 'PLACEMENT_NODES_INVALID' };
  const nodes = [];
  for (const n of input.nodes) {
    if (n !== null && typeof n !== 'string') return { placement: null, error: 'PLACEMENT_NODES_INVALID' };
    const k = nodeKey(n);
    if (nodes.includes(k)) return { placement: null, error: 'PLACEMENT_NODES_DUPLICATE' };
    if (k !== null && !(await resolveNode(k))) return { placement: null, error: 'SATELLITE_NOT_FOUND' };
    nodes.push(k);
  }
  if (mode === 'single' && nodes.length !== 1) return { placement: null, error: 'PLACEMENT_NODES_INVALID' };
  if (mode !== 'single' && nodes.length < 2) return { placement: null, error: 'PLACEMENT_NODES_INVALID' };
  let graceSeconds = DEFAULT_GRACE_SECONDS;
  if (input.graceSeconds !== undefined) {
    if (!Number.isInteger(input.graceSeconds) || input.graceSeconds < MIN_GRACE_SECONDS || input.graceSeconds > MAX_GRACE_SECONDS) return { placement: null, error: 'PLACEMENT_INVALID' };
    graceSeconds = input.graceSeconds;
  }
  if (input.failback !== undefined && typeof input.failback !== 'boolean') return { placement: null, error: 'PLACEMENT_INVALID' };
  return { placement: { mode, nodes, failback: mode === 'failover' && input.failback === true, graceSeconds }, error: null };
}

/**
 * Nœud actif initial / de référence : premier nœud en ligne de la liste (le maître est toujours en ligne), sinon le premier.
 * `isOnline(satelliteId)` → boolean.
 */
export function pickActive(nodes, isOnline) {
  const on = nodes.find((n) => n === null || isOnline(n));
  return on === undefined ? nodes[0] : on;
}

/** `file-manager` ⊇ `web-server` : manque-t-il des nœuds à la source ? → liste des nœuds absents (vide = OK). */
export const missingNodes = (consumerNodes, sourceNodes) => consumerNodes.filter((n) => !sourceNodes.includes(n));
