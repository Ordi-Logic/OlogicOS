import { getPolicy } from './store.js';
import { TOOL_NAME } from './validate.js';

// L'assistant ne s'appelle jamais lui-même (récursion) : ses propres outils MCP sont exclus du catalogue.
const SELF_PREFIX = 'ologicos_copilot_';

/**
 * Catalogue d'outils proposé au LLM, découvert dynamiquement via ctx.mcp (registre MCP du cœur).
 * Filtres : politique admin (modules/outils interdits), modules désactivés pour la session, mode lecture seule.
 * Retourne { tools: Map<nom, def>, all: [...] } ; `all` porte aussi l'état « autorisé » pour l'inspecteur.
 */
/** Options de principal `ctx.mcp` pour un utilisateur : son rôle et, s'il est restreint, ses modules autorisés. */
export const scopeOf = (actor) => ({
  actor: actor.id, role: actor.role, userId: actor.id,
  ...(actor.role !== 'admin' && Array.isArray(actor.allowedModules) ? { modules: actor.allowedModules } : {}),
});

export async function buildCatalog(ctx, { actor, mode = 'full', disabledModules = [] }) {
  const policy = await getPolicy(ctx);
  const raw = ctx.mcp.listTools(scopeOf(actor));
  const tools = new Map(); const all = [];
  for (const t of raw) {
    if (t.name.startsWith(SELF_PREFIX) || !TOOL_NAME.test(t.name)) continue;
    const reasons = [];
    if (t.moduleId && policy.deniedModules.includes(t.moduleId)) reasons.push('policy_module');
    if (policy.deniedTools.includes(t.name)) reasons.push('policy_tool');
    if (t.moduleId && disabledModules.includes(t.moduleId)) reasons.push('session_module');
    if (mode === 'readonly' && !t.readOnly) reasons.push('read_only_mode');
    const def = { ...t, allowed: reasons.length === 0, deniedBy: reasons[0] ?? null };
    all.push(def);
    if (def.allowed) tools.set(t.name, def);
  }
  return { tools, all, policy };
}

/** Définitions au format neutre attendu par les adaptateurs. */
// Ordre stable (nom) : le préfixe de la requête reste identique d'un tour à l'autre (cache du fournisseur).
export const toLlmTools = (tools) => [...tools.values()].sort((a, b) => a.name.localeCompare(b.name)).map((t) => ({ name: t.name, description: t.description, parameters: llmSchema(t) }));
/** Les champs `approvalSecrets` sont saisis par l'humain sur la carte d'approbation : retirés du schéma vu par le LLM. */
export function llmSchema(t) {
  const hidden = t.approvalSecrets?.fields;
  if (!hidden?.length) return t.inputSchema;
  return { ...t.inputSchema, properties: Object.fromEntries(Object.entries(t.inputSchema.properties ?? {}).filter(([k]) => !hidden.includes(k))) };
}
