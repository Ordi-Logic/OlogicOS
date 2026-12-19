import { routeIntent, BASE_TOOLS } from '../../router.js';
import { GENERAL } from '../../specialists.js';
import { mentionedModules, MAX_MODULES } from '../../module-scope.js';
import { planRouting } from '../engine.js';

// Étape « routage + spécialiste + portée des outils » du pipeline (anciennement en ligne dans `runAgent`).
// Fonction d'étape : reçoit son environnement explicitement, retourne l'état calculé ; n'élargit jamais le catalogue `allowed`.
// Les dépendances partagées avec la boucle d'exécution (closures de `runAgent`) sont injectées par `env`.

/**
 * @param {object} env
 *  ctx, config, userText, history, signal, step : contexte du tour
 *  allowed (Map) : catalogue autorisé (seule autorité), specialists, recipes, aliases, modules : données du tour
 *  session (mutable), sessionTools, previousSpecialistIds : état de conversation
 *  loadInstances, moduleTools, expandable, rememberModule : aides de portée par module
 *  viaModule (Set, mutable) : outils chargés seulement via leur module
 *  maxSessionTools, maxSpecialists, requestToolDef : constantes et outil virtuel de `agent.js`
 *  workflow (validé), facts { mode, role } : graphe à parcourir et faits disponibles pour les nœuds `switch`
 * @returns {{ active: Map, specialist: object, otherSpecialists: object[], recipe: object|null, executor: object|null, outputs: object }}
 */
export async function routeStep(env) {
  const {
    ctx, config, userText, history, signal, step, allowed, specialists, recipes, aliases, modules,
    session, sessionTools, previousSpecialistIds, loadInstances, moduleTools, expandable, rememberModule, viaModule,
    maxSessionTools, maxSpecialists, requestToolDef, workflow, facts,
  } = env;

  step('intent', 'running', { model: config.intent.modelName, total: allowed.size });
  // Si une branche du graphe ignore la session, le routeur ne reçoit pas les outils de session (il propose alors l'ensemble complet, sur-ensemble sûr).
  const routerSessionTools = workflow.nodes.some((n) => n.type === 'tools' && !n.params.keepSession) ? [] : sessionTools;
  // Le graphe décide ; le catalogue `allowed` reste la seule autorité sur les outils.
  const plan = await planRouting(workflow, {
    facts,
    runIntent: (p) => routeIntent({
      ctx, userText, history, extraPrompt: p.systemPrompt ?? '', tools: allowed, specialists, signal, previousSpecialistIds, aliases, recipes, previousRecipeId: session.recipeId ?? null,
      sessionTools: routerSessionTools,
      config: { ...config, routingMinConfidence: p.minConfidence ?? config.routingMinConfidence, intent: { ...config.intent, timeoutMs: p.timeoutSec ? p.timeoutSec * 1000 : config.intent.timeoutMs } },
    }),
  });
  const { route } = plan;
  const keptTools = plan.keepSession ? sessionTools : [];
  // Session d'abord, outils du tour ensuite (priorité en cas de plafond).
  const recipe = route.recipeId && recipes[route.recipeId] ? recipes[route.recipeId] : null;
  // Seules les recettes « persistantes » (multi-tours, ex. provisionnement) restent actives au tour suivant ; les autres se redéterminent.
  session.recipeId = recipe?.persistent ? recipe.id : null;
  // Tous les outils de la recette sont chargés d'office (toujours intersectés avec le catalogue autorisé).
  const names = [...new Set([...BASE_TOOLS, ...keptTools, ...(recipe?.tools ?? []), ...route.toolNames, ...plan.alwaysTools])].filter((n) => allowed.has(n));
  const core = names.filter((n) => BASE_TOOLS.includes(n)); const rest = names.filter((n) => !BASE_TOOLS.includes(n)).slice(-maxSessionTools);
  const active = new Map([...core, ...rest].map((n) => [n, allowed.get(n)]));
  // Modules identifiés, du signal le plus fort au plus faible : message, routage, réponse précédente, conversation.
  const moduleOf = (list) => list.map((n) => allowed.get(n)?.moduleId);
  const instances = await loadInstances();
  const lastAnswer = history.filter((m) => m.role === 'assistant').at(-1)?.content;
  const identified = [...new Set([
    ...mentionedModules(userText, instances, modules),
    ...moduleOf([...route.toolNames, ...(recipe?.tools ?? [])]),
    ...mentionedModules(lastAnswer, instances, modules),
    ...[...(session.moduleIds ?? [])].reverse(),
    ...moduleOf([...sessionTools].reverse()),
  ])].filter(expandable).slice(0, MAX_MODULES);
  for (const id of [...identified].reverse()) {
    rememberModule(id);
    for (const t of moduleTools(id)) if (!active.has(t.name)) { active.set(t.name, t); viaModule.add(t.name); }
  }
  const specialist = (plan.specialistId && specialists.find((x) => x.enabled && x.id === plan.specialistId)) || specialists.find((x) => x.id === route.specialistId) || specialists.find((x) => x.id === GENERAL);
  const otherSpecialists = previousSpecialistIds.filter((id) => id !== specialist.id && id !== GENERAL).map((id) => specialists.find((x) => x.enabled && x.id === id)).filter(Boolean).slice(-(maxSpecialists - 1));
  session.specialistIds = [...new Set([...previousSpecialistIds.filter((id) => id !== specialist.id), specialist.id])].slice(-maxSpecialists);
  step('intent', route.fallback ? 'fallback' : 'ok', {
    model: route.model, durationMs: route.durationMs, specialistId: specialist.id, tools: [...active.keys()], loaded: active.size, total: allowed.size,
    modules: identified, sessionTools: keptTools.length, workflow: { id: workflow.id, path: plan.path }, recipe: recipe?.id ?? null, reasoning: route.reasoning, confidence: route.confidence, reason: route.reason,
  });
  step('specialist', 'ok', { specialistId: specialist.id });
  if (allowed.size > active.size) active.set(requestToolDef.name, requestToolDef);
  return { active, specialist, otherSpecialists, recipe, executor: plan.executor, outputs: plan.outputs };
}
