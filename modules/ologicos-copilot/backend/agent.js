import { findInstance, CORE_INSTANCE_TOOLS } from './instance-ref.js';
import { actionNotice } from './action-notice.js';
import { providerOf } from './providers/index.js';
import { buildCatalog, scopeOf, toLlmTools, llmSchema } from './tools.js';
import { fitContext, fitLoop, requestCost, estimateTokens, hasRoom, resultLimit } from './context.js';
import { compactResult, digestResult, projectResult } from './compact.js';
import { callKey, admitsFailure, failureNotice, verifyInstances, chatWithRetry, MAX_CONSECUTIVE_FAILURES } from './reliability.js';
import { clarifyForm, clarifyNote } from './workflow/steps/clarify-step.js';
import { planOf } from './workflow/steps/plan-step.js';
import { buildSystemPrompt } from './prompt.js';
import { redactDeep, boundedJson } from './redact.js';
import { BASE_TOOLS } from './router.js';
import { routeStep } from './workflow/steps/route-step.js';
import { resolveWorkflow, workflowSettings } from './workflow/index.js';
import { specialistOfTool } from './specialists.js';
import { buildRecipes, attachRecipes } from './recipes.js';
import { promisesLater } from './followups.js';
import { getSpecialists, getCustomRecipes } from './store.js';
import { MAX_MODULES, MAX_MODULE_TOOLS } from './module-scope.js';

// Outil virtuel : permet au modèle principal de charger des outils du catalogue AUTORISÉ que le routeur n'avait pas retenus.
export const REQUEST_TOOL = 'copilot_request_tools';
const EXTRA_BUDGET = 16;
export const MAX_SESSION_TOOLS = 24; // outils conservés d'un message à l'autre dans une conversation (borne les tokens)
const MAX_SESSION_SPECIALISTS = 3;
const requestToolDef = {
  name: REQUEST_TOOL, moduleId: null, readOnly: true, destructive: false, virtual: true,
  description: 'Load additional tools that are not currently loaded, by exact name, by a short keyword search, or all the tools of a module (`modules`). Loaded tools stay available for the rest of the conversation. Has no side effect.',
  inputSchema: { type: 'object', additionalProperties: false, properties: { tools: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 64 } }, modules: { type: 'array', maxItems: 3, items: { type: 'string', maxLength: 64 } }, search: { type: 'string', maxLength: 80 } } },
};

const BROKEN_NOTICE = '\n[SYSTEM NOTICE: several tool calls failed in a row. Stop calling tools and tell the user what was done, what failed and what they can do.]';
const LIMIT_NOTICE = '\n[SYSTEM NOTICE: the tool-call budget is exhausted. Answer now with what you have, without calling any more tools.]';
const MAX_HISTORY = 30;
const MAX_PARALLEL_READS = 4; // lectures d'une même réponse du modèle exécutées en même temps
const SCHEDULERS = ['copilot_schedule_check', 'copilot_wait_for'];
const NO_SCHEDULE_NOTICE = '[SYSTEM NOTICE: you just told the user you would come back or check later, but no check is scheduled: nothing will happen. Now either call `copilot_schedule_check` (`delaySec` is in SECONDS, minimum 60: 5 minutes = 300) or `copilot_wait_for`, or tell the user plainly that you will NOT check again and what they should do.]';

/** Messages persistés → historique texte pour le LLM (les échanges d'outils des tours précédents sont résumés par la réponse). */
export function historyOf(messages = []) {
  return messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-MAX_HISTORY).map((m) => ({ role: m.role, content: m.content }));
}

/** Outils de session d'une conversation : champ persisté, sinon dérivé des appels déjà faits (conversations antérieures). */
export function sessionOf(conversation) {
  const derived = (conversation?.messages ?? []).flatMap((m) => (m.parts ?? []).filter((p) => p.type === 'tool' && typeof p.name === 'string').map((p) => p.name));
  const tools = Array.isArray(conversation?.sessionTools) ? conversation.sessionTools : [...new Set(derived)];
  const specialistIds = Array.isArray(conversation?.specialistIds) ? conversation.specialistIds : [];
  const moduleIds = Array.isArray(conversation?.moduleIds) ? conversation.moduleIds.filter((id) => typeof id === 'string').slice(-MAX_MODULES) : [];
  return { tools: tools.filter((n) => typeof n === 'string').slice(-MAX_SESSION_TOOLS), moduleIds, specialistIds, recipeId: conversation?.recipeId ?? null };
}

/** Fusion récence-d'abord : les outils touchés (chargés ou appelés) passent en fin de liste ; l'éviction retire les plus anciens. */
export function mergeSessionTools(previous, touched, max = MAX_SESSION_TOOLS) {
  const drop = new Set([...BASE_TOOLS, REQUEST_TOOL]);
  const seen = new Set(touched);
  const merged = [...previous.filter((n) => !seen.has(n)), ...touched].filter((n) => !drop.has(n));
  return [...new Set(merged)].slice(-max);
}

/**
 * Boucle ReAct / tool-calling en flux.
 * - `emit(type, payload)` : diffusion temps réel (no-op en mode MCP) ;
 * - `approve(req)` : Promise<{decision, by, at}> pour les outils modificateurs (jamais appelé en lecture seule) ;
 * - `parts` (mutable) : suite ordonnée { type:'text'|'tool' } reconstituant la réponse, conservée même en cas d'échec.
 * Retourne { status: 'done'|'limit'|'cancelled', text, iterations, toolsUsed, usage } ; lève LlmError si le fournisseur échoue.
 */
export async function runAgent({
  ctx, instance, config, history = [], userText, language = 'fr', actor, mode = 'full', disabledModules = [],
  signal, emit = () => {}, approve = null, parts = [], now = new Date(), trace = [], interactive = true,
  isGranted = () => false, // autorisations de session : (outil, instanceId) → bool
  preapproval = () => null, // réveil : (outil, args) → { decision:'preapproved', by, at } (consommée) | 'ask' | null
  localTools = null, memories = [], // outils locaux `copilot_*` (conversation interactive uniquement) et notes de l'utilisateur
  session = { tools: [], moduleIds: [], specialistIds: [], recipeId: null }, // mutable : l'appelant le persiste (même si le tour échoue ou est annulé)
  planOnly = false, workflowOverride = null, // exécution à blanc d'un workflow : s'arrête après le routage (ni modèle principal, ni outil)
}) {
  const provider = providerOf(config.providerType);
  const scope = scopeOf(actor); // droits de l'utilisateur, appliqués au catalogue, aux contrôles et à l'exécution
  const { tools: allowed } = await buildCatalog(ctx, { actor, mode, disabledModules });

  // Télémétrie du pipeline : étapes conservées dans `parts` (relecture) et diffusées en direct.
  const steps = [];
  parts.push({ type: 'pipeline', steps });
  const step = (name, status, data = {}) => {
    const s = { step: name, status, ts: new Date().toISOString(), ...data };
    const i = name === 'extend' ? -1 : steps.findIndex((x) => x.step === name);
    if (i >= 0) steps[i] = s; else steps.push(s);
    emit('pipeline-step', s);
  };

  // Étape 1 : routage d'intention (repli `general` + outils de base en cas d'échec). Le catalogue `allowed` reste la seule autorité.
  const specialists = await getSpecialists(ctx);
  // Les outils de session sont réintersectés avec `allowed` à CHAQUE tour : droits, politique et mode lecture seule priment toujours.
  // Modules chargés (+ mots-clés produit déclarés par les manifestes) : utiles au routeur comme au prompt.
  const modsRes = await ctx.mcp.callTool('ologicos_list_modules', {}, { ...scope, readOnly: true });
  const modules = (modsRes.isError ? [] : modsRes.value ?? []).filter((m) => m.status === 'loaded' && !disabledModules.includes(m.id));
  // Recettes déclarées par les manifestes (`copilot.recipes`) + recettes intégrées ; échec de lecture = recettes intégrées seules.
  const recRes = await ctx.mcp.callTool('core_list_recipes', {}, { ...scope, readOnly: true }).catch(() => ({ isError: true }));
  const customRecipes = await getCustomRecipes(ctx).catch(() => []); // recettes de l'admin ; lecture en erreur = aucune
  const recipes = attachRecipes(buildRecipes(recRes.isError ? [] : recRes.value ?? [], (r) => specialistOfTool({ moduleId: r.moduleId }, () => r.category, specialists), customRecipes), specialists);
  const aliases = Object.fromEntries(modules.filter((m) => m.aliases?.length).map((m) => [m.id, m.aliases]));
  const sessionTools = (session.tools ?? []).filter((n) => allowed.has(n) && !BASE_TOOLS.includes(n));
  const previousSpecialistIds = session.specialistIds ?? [];
  const toolsUsed = [];
  // Outils présents seulement parce que leur module est identifié : mémorisés par module (`session.moduleIds`), pas un par un.
  const viaModule = new Set();
  const moduleTools = (id) => [...allowed.values()].filter((t) => t.moduleId === id);
  const expandable = (id) => { const n = id ? moduleTools(id).length : 0; return n > 0 && n <= MAX_MODULE_TOOLS; };
  const rememberModule = (id) => { session.moduleIds = [...(session.moduleIds ?? []).filter((x) => x !== id), id].slice(-MAX_MODULES); };
  let instanceList = null; // chargé à la demande (modules cités, carte d'approbation, contrôle des instanceId)
  const loadInstances = async (fresh = false) => {
    if (!instanceList || fresh) {
      const r = await ctx.mcp.callTool('ologicos_list_instances', {}, { ...scope, readOnly: true });
      instanceList = r.isError ? [] : r.value ?? [];
    }
    return instanceList;
  };
  // Workflow de l'instance (jamais bloquant : repli sur le workflow intégré = pipeline historique).
  const workflow = workflowOverride ?? await resolveWorkflow(ctx, config);
  const wfs = workflowSettings(workflow);
  let active = allowed; let specialist = null; let routed = false; let otherSpecialists = []; let recipe = null; let nodeOutputs = {}; let intent = null;
  let exec = wfs.executor; // exécuteur du chemin : connu d'avance sans routeur, sinon fixé par le parcours du graphe
  if (config.routingEnabled && wfs.routing && allowed.size > 0) {
    routed = true;
    ({ active, specialist, otherSpecialists, recipe, executor: exec, outputs: nodeOutputs, intent } = await routeStep({
      ctx, config, userText, history, signal, step, allowed, specialists, recipes, aliases, modules,
      session, sessionTools, previousSpecialistIds, loadInstances, moduleTools, expandable, rememberModule, viaModule,
      maxSessionTools: MAX_SESSION_TOOLS, maxSpecialists: MAX_SESSION_SPECIALISTS, requestToolDef,
      workflow, facts: { mode, role: actor.role },
    }));
  }
  if (planOnly) {
    const names = [...active.values()].filter((t) => !t.virtual).map((t) => t.name);
    return { status: 'planned', routed, workflowId: workflow.id, specialist: specialist?.id ?? null, recipe: recipe?.id ?? null, toolCount: names.length, tools: names.slice(0, 100), allowedCount: allowed.size, steps, nodeOutputs };
  }
  // Mémorise (chargés + appelés) pour les prochains messages de la conversation.
  const syncSession = () => { if (!routed) return; session.tools = mergeSessionTools(sessionTools, [...active.keys()].filter((n) => !active.get(n)?.virtual && !viaModule.has(n) && !sessionTools.includes(n)).concat(toolsUsed)); };
  // Outils modificateurs chargés automatiquement pendant la réponse en cours : le modèle n'en a pas encore vu le schéma.
  const awaitingSchema = new Set();
  const evicted = new Set(); // retirés faute de place : rechargés seulement si le modèle les demande
  let roomFor = () => true; // défini une fois la requête construite
  /** Module identifié en cours de tour (outil chargé ou appelé, instance visée) : charge le reste de ses outils, hors budget. */
  const expandModule = (id) => {
    if (!routed || !expandable(id)) return;
    rememberModule(id);
    const added = moduleTools(id).filter((t) => !active.has(t.name) && !evicted.has(t.name));
    // Un module entier ne doit pas chasser les résultats déjà obtenus : sans place, ses outils se chargent un par un.
    if (added.length && !roomFor(added)) return;
    for (const t of added) {
      active.set(t.name, t); viaModule.add(t.name);
      if (!t.readOnly) awaitingSchema.add(t.name);
    }
    if (added.length) step('extend', 'ok', { tools: added.map((t) => t.name), modules: [id] });
  };
  let extraLeft = EXTRA_BUDGET;
  const extend = (args) => {
    const names = [];
    for (const n of Array.isArray(args?.tools) ? args.tools : []) if (typeof n === 'string' && allowed.has(n) && !active.has(n)) names.push(n);
    const words = String(args?.search ?? '').toLowerCase().split(/[^a-z0-9_]+/).filter((w) => w.length > 2);
    if (words.length) {
      const scored = [...allowed.values()].filter((t) => !active.has(t.name) && !names.includes(t.name))
        .map((t) => ({ t, n: words.filter((w) => `${t.name} ${t.description}`.toLowerCase().includes(w)).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
      names.push(...scored.map((x) => x.t.name));
    }
    for (const m of Array.isArray(args?.modules) ? args.modules : []) {
      if (typeof m !== 'string') continue;
      for (const t of allowed.values()) if (t.moduleId === m && !active.has(t.name) && !names.includes(t.name)) names.push(t.name);
    }
    const added = [...new Set(names)].slice(0, extraLeft);
    for (const n of added) active.set(n, allowed.get(n));
    extraLeft -= added.length;
    if (extraLeft <= 0) active.delete(REQUEST_TOOL);
    if (added.length) step('extend', 'ok', { tools: added });
    for (const id of new Set(added.map((n) => allowed.get(n).moduleId))) expandModule(id);
    syncSession();
    return added;
  };

  syncSession();
  // Outils locaux : toujours disponibles en conversation, hors routage et hors `sessionTools`. `active` peut être `allowed` : copie.
  if (localTools?.size) {
    active = new Map(active);
    for (const [n, def] of localTools) active.set(n, def);
  }
  // Y compris les modules chargés en partie : sinon le modèle conclut que les outils manquants n'existent pas.
  const unloadedModules = routed ? modules.map((m) => m.id).filter((id) => moduleTools(id).some((t) => !active.has(t.name))) : [];
  // Identifiants donnés d'emblée : l'historique ne conserve pas les résultats d'outils, le modèle les inventerait sinon.
  const toolModules = new Set([...allowed.values()].map((t) => t.moduleId));
  const instances = (await loadInstances().catch(() => [])).filter((i) => toolModules.has(i.moduleId));
  // Modèle dédié du spécialiste retenu (optionnel) : n'affecte que la boucle d'exécution, jamais le routage ni les droits.
  const dm = specialist?.model;
  const sameHost = !dm?.baseUrl || dm.baseUrl === config.baseUrl;
  const chatConfig = dm && dm.sameAsMain === false && dm.modelName && dm.baseUrl
    ? { ...config, providerType: dm.providerType, baseUrl: dm.baseUrl, modelName: dm.modelName, temperature: dm.temperature ?? config.temperature, apiKey: dm.apiKey || (sameHost ? config.apiKey : undefined) }
    : config;
  const chatProvider = chatConfig === config ? provider : providerOf(chatConfig.providerType);
  const system = buildSystemPrompt({ instances, language, modules, now, mode, override: config.systemPromptOverride, workflowPrompt: exec?.systemPrompt ?? '', toolCount: [...active.values()].filter((t) => !t.virtual).length, specialist, routed, otherSpecialists, unloadedModules, recipe, localTools: localTools ? [...localTools.keys()] : [], memories, trace });

  const nameOf = async (id) => (id ? (await loadInstances()).find((i) => i.instanceId === id)?.name ?? null : null);
  /** id → nom des instances citées dans les arguments : pour la carte d'approbation seulement, jamais renvoyé au modèle. */
  const namesIn = async (args) => {
    const byId = new Map((await loadInstances()).map((i) => [i.instanceId, i.name]));
    const names = {};
    const walk = (v) => {
      if (typeof v === 'string') { if (byId.has(v)) names[v] = byId.get(v); } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(args);
    return names;
  };

  /**
   * Contrôle préalable (AVANT toute carte d'approbation) : champs requis du schéma et `instanceId` réellement existant pour le module.
   * Renvoie un message explicite que le modèle peut corriger au lieu d'une erreur brute après approbation humaine.
   */
  async function preflight(def, tc) {
    const schema = def.inputSchema ?? {};
    const args = tc.args ?? {};
    // Facultatif (module singleton) ou absent (outil `noInstance`) : le cœur s'en charge.
    const batch = Array.isArray(args.instanceIds) && !!schema.properties?.instanceIds;
    if (batch && args.instanceId) return { error: 'invalid_call', message: 'Use either `instanceId` or `instanceIds`, not both.' };
    if (batch && def.moduleId) {
      const refs = args.instanceIds.filter((r) => typeof r === 'string' && r);
      if (!refs.length || refs.length > 20) return { error: 'invalid_call', message: '`instanceIds` must contain 1 to 20 instance references.' };
      const resolve = (list) => refs.map((r) => ({ r, found: findInstance(list, r, def.moduleId) }));
      let hits = resolve(await loadInstances());
      if (hits.some((h) => !h.found)) hits = resolve(await loadInstances(true));
      const own = (await loadInstances()).filter((i) => i.moduleId === def.moduleId).map((i) => ({ instanceId: i.instanceId, name: i.name, ...(i.hostname ? { hostname: i.hostname } : {}), enabled: i.enabled }));
      const unknown = hits.filter((h) => !h.found).map((h) => h.r);
      if (unknown.length) return { error: 'unknown_instance', message: `instanceIds ${JSON.stringify(unknown)} do not exist for module ${def.moduleId}. Never invent identifiers. Use some of: ${JSON.stringify(own)}.` };
      // Instances désactivées : ignorées (le lot se poursuit avec les autres) ; erreur seulement si toutes le sont.
      const active = hits.filter((h) => h.found.enabled !== false);
      if (!active.length) return { error: 'instance_disabled', message: `Instance(s) ${JSON.stringify(hits.map((h) => h.found.name))} are disabled: ask the user to complete their secrets and enable them.` };
      args.instanceIds = [...new Set(active.map((h) => h.found.instanceId))];
    }
    const needsInstance = !batch && ((schema.required ?? []).includes('instanceId') || (!!schema.properties?.instanceId && !!args.instanceId));
    const missing = (schema.required ?? []).filter((k) => k !== 'instanceId' && (args[k] === undefined || args[k] === null || args[k] === ''));
    if (missing.length) {
      const props = Object.keys(schema.properties ?? {}).filter((k) => k !== 'instanceId');
      return { error: 'missing_arguments', message: `Missing required argument(s): ${missing.join(', ')}. Accepted arguments: ${props.join(', ')}. Call the tool again with the required arguments.` };
    }
    if (!batch && !args.instanceId && !!schema.properties?.instanceIds && !(schema.required ?? []).includes('instanceId')) {
      return { error: 'missing_arguments', message: 'Missing `instanceId` (one instance) or `instanceIds` (several instances in a single call). Take them from the configured instances.' };
    }
    if (needsInstance && def.moduleId) {
      const wanted = typeof args.instanceId === 'string' ? args.instanceId : '';
      const match = (list) => findInstance(list, wanted, def.moduleId);
      let found = match(await loadInstances());
      if (!found) found = match(await loadInstances(true)); // l'instance a pu être créée pendant ce tour
      if (!found) {
        const own = (await loadInstances()).filter((i) => i.moduleId === def.moduleId).map((i) => ({ instanceId: i.instanceId, name: i.name, ...(i.hostname ? { hostname: i.hostname } : {}), enabled: i.enabled }));
        return {
          error: 'unknown_instance',
          message: own.length
            ? `instanceId "${wanted}" does not exist for module ${def.moduleId}. Never invent identifiers. Use one of: ${JSON.stringify(own)}.`
            : `Module ${def.moduleId} has no configured instance. Tell the user to add one (core_get_module_schema then core_create_instance, or the module settings); do not guess an instanceId.`,
        };
      }
      if (found.enabled === false) return { error: 'instance_disabled', message: `Instance "${found.name}" is disabled: ask the user to complete its secrets and enable it.` };
      // Nom → id avant approbation : carte, autorisations de session, pré-approbations et audit restent indexés sur l'id.
      args.instanceId = found.instanceId;
    } else if (!def.moduleId && CORE_INSTANCE_TOOLS.has(tc.name) && args.instanceId) {
      const scopeModule = typeof args.moduleId === 'string' && args.moduleId ? args.moduleId : null;
      const found = findInstance(await loadInstances(), args.instanceId, scopeModule) ?? findInstance(await loadInstances(true), args.instanceId, scopeModule);
      if (found) args.instanceId = found.instanceId; // sinon le cœur répond « instance introuvable »
    }
    // Test à blanc du cœur (schéma complet des arguments, jetons secretref, validations de création) : évite toute demande
    // d'approbation pour un appel qui échouerait de toute façon.
    if (typeof ctx.mcp.precheck === 'function') {
      const pre = await ctx.mcp.precheck(tc.name, args, { ...scope, readOnly: mode === 'readonly' });
      if (pre && pre.ok === false) return { error: 'invalid_call', message: `${pre.message}. Fix the arguments and call the tool again; the user has not been asked anything yet.` };
      if (pre?.nothingToDo) return { nothingToDo: { status: 'nothing_to_do', message: `${pre.nothingToDo.message ?? ''} Nothing was run and no approval was asked. This is not an error.`.trim() } };
    }
    return null;
  }

  // Fenêtre du modèle : on écarte d'abord les outils venus du module entier, puis ceux de la session, puis le vieil historique.
  const past = [...history];
  const droppable = [...[...viaModule].reverse(), ...sessionTools].filter((n) => !BASE_TOOLS.includes(n));
  const schemaOf = (t) => ({ name: t.name, description: t.description, parameters: llmSchema(t) });
  const { contextWindow } = chatConfig;
  const fit = fitContext({ contextWindow, system, active: (active = new Map(active)), history: past, userText, droppable, schemaOf });
  for (const n of fit.droppedTools) evicted.add(n);
  if (fit.droppedTools.length || fit.droppedMessages) step('context', 'ok', { dropped: fit.droppedTools.length, droppedMessages: fit.droppedMessages, tokens: { in: fit.estimated, out: 0, estimated: true } });
  if (fit.droppedTools.length) active.set(REQUEST_TOOL, requestToolDef);
  const messages = [...past, { role: 'user', content: userText }];
  let pastCount = past.length; let tokenRatio = 1; // tokens comptés par le fournisseur / estimés
  const lightened = { digested: 0, dropped: fit.droppedTools.length, droppedMessages: fit.droppedMessages };
  const maxResult = resultLimit(contextWindow);
  roomFor = (tools) => hasRoom({ contextWindow, used: requestCost({ system, messages, active, schemaOf }) * tokenRatio, tokens: tools.reduce((a, t) => a + estimateTokens(schemaOf(t)), 0) * tokenRatio });
  /** Allège la requête avant de rappeler le modèle : résultats anciens, outils inutilisés, vieil historique. */
  const lighten = () => {
    if (!contextWindow) return;
    const unused = [...viaModule].reverse().filter((n) => !toolsUsed.includes(n));
    const f = fitLoop({ contextWindow, system, messages, active, past: pastCount, droppable: unused, schemaOf, ratio: tokenRatio });
    if (!f.digested && !f.droppedTools.length && !f.droppedMessages) return;
    pastCount -= f.droppedMessages;
    for (const n of f.droppedTools) evicted.add(n);
    if (f.droppedTools.length && extraLeft > 0) active.set(REQUEST_TOOL, requestToolDef);
    lightened.digested += f.digested; lightened.dropped += f.droppedTools.length; lightened.droppedMessages += f.droppedMessages;
    step('context', 'ok', { ...lightened, tokens: { in: f.estimated, out: 0, estimated: true } });
  };
  const maxIter = exec?.maxToolIterations ?? config.maxToolIterations;
  const usage = { in: 0, out: 0 };
  let iterations = 0; let status = 'done'; let finalText = '';
  let scheduled = false; let nudged = false; // garde-fou « promesse de retour sans réveil »

  /**
   * Définition de l'outil appelé. Un outil autorisé mais non chargé (nom lu dans une recette, un résultat d'outil, l'historique)
   * est chargé à la volée, sur le même budget que `copilot_request_tools`. Lecture seule : exécuté tout de suite. Modificateur :
   * jamais exécuté avant que le modèle l'ait rappelé avec le schéma sous les yeux (arguments devinés sinon).
   */
  function resolveCall(name) {
    let def = active.get(name);
    if (!def && routed && allowed.has(name)) {
      if (extraLeft <= 0) return { error: { error: 'tool_budget_exhausted', message: `Tool "${name}" is not loaded and the tool-loading budget for this request is exhausted. Do not call it again and do not try to load tools: continue with the tools already loaded, or tell the user what remains to be done in a new message.` } };
      extend({ tools: [name] });
      def = active.get(name);
      if (!def.readOnly) awaitingSchema.add(name);
    }
    if (!def) {
      if (name === REQUEST_TOOL && routed && extraLeft <= 0) return { error: { error: 'tool_budget_exhausted', message: 'The tool-loading budget for this request is exhausted: no more tools can be loaded. Continue with the tools already loaded.' } };
      return { error: { error: 'unknown_or_disabled_tool', message: `Tool "${name}" does not exist or is not permitted. Do not call it again.${active.has(REQUEST_TOOL) ? ` To find another tool, use ${REQUEST_TOOL} with a short search.` : ''}` } };
    }
    if (awaitingSchema.has(name)) return { def, error: { error: 'tool_loaded_retry', message: `Tool "${name}" was not loaded; it is loaded now but was NOT executed. Read its schema, then call it again with the correct arguments.` } };
    return { def };
  }

  /**
   * Certains modèles traitent un module comme un outil « dispatcher » : `windows` + `{ tool: 'windows_check_updates', … }`.
   * L'appel est réécrit vers l'outil réel AVANT tout contrôle (chargement, préflight, approbation), et seulement si cet outil
   * est autorisé et appartient au module nommé.
   */
  function unwrapDispatcherCall(tc) {
    if (active.has(tc.name) || allowed.has(tc.name) || tc.argsError) return;
    const { tool, args: inner, ...rest } = tc.args ?? {};
    const owner = typeof tool === 'string' ? allowed.get(tool)?.moduleId : null;
    if (!owner || owner.replace(/-/g, '_') !== String(tc.name).replace(/-/g, '_')) return;
    tc.name = tool;
    tc.args = { ...rest, ...(inner && typeof inner === 'object' && !Array.isArray(inner) ? inner : {}) };
  }

  // Garde-fous de la boucle : appels déjà en échec, échecs consécutifs, actions non abouties, plan à valider.
  const failedCalls = new Set(); let failures = 0; const unresolved = new Map(); let pendingPlan = null; let planRejected = false;
  const read = (tool, args) => ctx.mcp.callTool(tool, args, { ...scope, readOnly: true, signal });

  /** Exécute un appel → { value (masquée), message : contenu pour le modèle et, si le résultat peut être allégé, `digest` / `shorten` }. */
  async function executeCall(tc) {
    unwrapDispatcherCall(tc);
    const { def, error: unavailable } = resolveCall(tc.name);
    // Un secret réservé à la carte d'approbation n'est jamais accepté du modèle.
    const secretSpec = def?.approvalSecrets ?? null;
    if (secretSpec && tc.args) tc.args = Object.fromEntries(Object.entries(tc.args).filter(([k]) => !secretSpec.fields.includes(k)));
    let argsMasked = redactDeep(tc.args);
    let secrets = null;
    /** Défense en profondeur : une valeur saisie sur la carte ne revient ni au LLM, ni au navigateur, ni en base. */
    const scrub = (text) => Object.values(secrets ?? {}).reduce((acc, v) => acc.split(JSON.stringify(v).slice(1, -1)).join('********'), text);
    const part = { type: 'tool', id: tc.id, name: tc.name, moduleId: def?.moduleId ?? null, args: argsMasked, status: 'running' };
    parts.push(part);
    emit('tool-executing', { callId: tc.id, name: tc.name, moduleId: part.moduleId, args: argsMasked, instanceId: tc.args?.instanceId ?? null });

    const finish = (st, value, durationMs = 0) => {
      const safe = redactDeep(value);
      const text = scrub(boundedJson(safe)); // interface et base : format d'origine
      const forModel = st === 'ok' ? projectResult(tc.name, tc.args, safe) : safe;
      const shorten = (max) => scrub(compactResult(forModel, max));
      const content = shorten(maxResult);
      Object.assign(part, { status: st, durationMs, result: text, chars: content.length, tokens: estimateTokens(content) });
      emit('tool-result', { callId: tc.id, status: st, durationMs, result: text, tokens: part.tokens, ...(part.approval ? { approval: part.approval } : {}) });
      // Échecs, actions et réponses de l'utilisateur restent entiers : le compte rendu en dépend.
      const lossy = st === 'ok' && def?.readOnly && !def.virtual;
      return { value: safe, message: { content, ...(lossy ? { shorten, digest: scrub(digestResult(forModel)) } : {}) } };
    };

    if (unavailable) return finish('error', unavailable);
    if (tc.argsError) return finish('error', { error: 'invalid_arguments', message: 'Tool arguments were not valid JSON.' });
    const signature = def.virtual ? null : callKey(tc.name, tc.args);
    if (signature && failedCalls.has(signature)) {
      failures += 1;
      return finish('error', { error: 'repeated_call', message: 'This exact call already failed. Do not repeat it: change the arguments, use another tool, or tell the user.' });
    }
    if (def.virtual && def.handler) {
      const started = Date.now();
      let out;
      try { out = await def.handler(tc.args ?? {}, { callId: tc.id, allowed }); } catch (e) {
        ctx.logger.warn({ tool: tc.name, code: e.code ?? 'LOCAL_TOOL_ERROR' }, 'Outil local en échec');
        out = { error: 'tool_error', message: 'The tool failed.' };
      }
      if (!out?.error && SCHEDULERS.includes(tc.name)) scheduled = true;
      return finish(out?.error ? 'error' : 'ok', out, Date.now() - started);
    }
    if (def.virtual) {
      const loaded = extend(tc.args);
      return finish('ok', { loaded, message: loaded.length ? 'These tools are now available.' : 'No additional matching tool is available.' });
    }

    const bad = await preflight(def, tc);
    if (bad && !bad.nothingToDo) { failedCalls.add(signature); failures += 1; return finish('error', bad); }
    argsMasked = part.args = redactDeep(tc.args); // le contrôle préalable a pu remplacer un nom d'instance par son id
    const failureKey = `${tc.name} ${tc.args?.instanceId ?? (tc.args?.instanceIds ?? []).join(',')}`;
    // Rien à faire : ni carte d'approbation, ni exécution, et pas un échec.
    if (bad) { failures = 0; unresolved.delete(failureKey); return finish('ok', bad.nothingToDo); }

    if (!def.readOnly && (pendingPlan || planRejected)) {
      if (pendingPlan) {
        const plan = pendingPlan; pendingPlan = null;
        const { value: answer } = await executeCall({ id: `${tc.id}-plan`, name: 'copilot_ask_user', args: plan.form });
        planRejected = answer?.answers?.go !== plan.go;
      }
      if (planRejected) return finish('rejected', { error: 'plan_rejected', message: 'The user did not approve the plan: nothing that modifies the infrastructure was executed. Do not retry; ask what they want to change.' });
    }
    const fail = () => { if (!def.readOnly) unresolved.set(failureKey, tc.name); };

    // Politique globale (Paramètres système) : par défaut, tout outil destructif exige une confirmation humaine ; l'option
    // d'instance peut, en plus, l'exiger pour tous les outils modificateurs.
    const confirmDestructive = ctx.policy?.get().confirmDestructiveTools !== false;
    const needsApproval = !def.readOnly && (!!secretSpec || (def.destructive && confirmDestructive) || config.requireApprovalForDangerousTools);
    const instanceIds = Array.isArray(tc.args?.instanceIds) ? tc.args.instanceIds : null;
    const instanceId = instanceIds ? null : tc.args?.instanceId ?? null;
    const grantTargets = instanceIds ?? instanceId;
    // Décision prise à l'avance pour un réveil : « me demander au moment » prime sur une autorisation de session.
    const early = needsApproval && !secretSpec && approve && mode !== 'readonly' ? preapproval(tc.name, tc.args ?? {}) : null;
    if (early?.decision === 'preapproved') {
      part.approval = early;
    } else if (needsApproval && !secretSpec && approve && mode !== 'readonly' && early !== 'ask' && isGranted(tc.name, grantTargets)) {
      part.approval = { decision: 'granted', by: actor.id, at: new Date().toISOString() };
    } else if (needsApproval) {
      if (!approve || mode === 'readonly') return finish('rejected', { error: 'not_permitted', message: 'This action is not permitted in the current mode.' });
      const decision = await approve({ callId: tc.id, name: tc.name, moduleId: def.moduleId, destructive: def.destructive, args: tc.args, argsMasked, instanceId, instanceIds, instanceName: instanceIds ? (await Promise.all(instanceIds.map(nameOf))).filter(Boolean).join(', ') || null : await nameOf(instanceId), instanceNames: await namesIn(tc.args), secretSpec,
        notice: actionNotice({ name: tc.name, description: def.description, inputSchema: def.inputSchema, args: tc.args, instanceName: instanceIds ? (await Promise.all(instanceIds.map(nameOf))).filter(Boolean).join(', ') || null : await nameOf(instanceId) }) });
      part.approval = { decision: decision.decision, by: decision.by, at: decision.at };
      if (decision.decision !== 'approved') {
        const why = decision.decision === 'rejected' ? 'rejected_by_admin' : decision.decision === 'expired' ? 'approval_expired' : 'cancelled';
        fail();
        return finish('rejected', { error: why, message: 'The administrator did not approve this action: it was NOT executed. Do not retry it; propose alternatives.' });
      }
      secrets = decision.secrets ?? null;
    }

    const started = Date.now();
    let r;
    try {
      r = await ctx.mcp.callTool(tc.name, { ...tc.args, ...secrets }, { ...scope, readOnly: mode === 'readonly', signal });
    } catch (e) {
      r = { found: true, isError: true, message: e.message };
    }
    const durationMs = r.durationMs ?? Date.now() - started;
    toolsUsed.push(tc.name);
    if (!r.isError) {
      const target = def.moduleId ?? (CORE_INSTANCE_TOOLS.has(tc.name) ? findInstance(await loadInstances(), tc.args?.instanceId)?.moduleId : null);
      if (target) expandModule(target);
    }
    syncSession();
    if (!def.readOnly) {
      try {
        ctx.events.emit('ologicos-copilot.tool-audit', {
          tool: tc.name, moduleId: def.moduleId, userId: actor.id, outcome: r.isError ? 'error' : 'ok', durationMs,
          approvedBy: part.approval?.by ?? null, argKeys: Object.keys(tc.args ?? {}), ...(instanceIds ? { instanceCount: instanceIds.length } : {}), ...(part.approval?.decision === 'granted' ? { grant: true } : {}), ...(part.approval?.decision === 'preapproved' ? { preapproved: true } : {}),
        }, { instanceId: tc.args?.instanceId ?? null, severity: 'warning', persist: true });
      } catch { /* l'audit ne doit jamais casser la boucle */ }
    }
    if (!r.found || r.isError) { failedCalls.add(signature); failures += 1; fail(); } else {
      failures = 0;
      if (!def.readOnly) failedCalls.clear(); // l'état a changé : un appel refusé auparavant peut réussir
      if (r.value?.errorCount > 0) fail(); else unresolved.delete(failureKey);
    }
    if (!r.found) return finish('error', { error: 'unknown_or_disabled_tool' }, durationMs);
    if (!r.isError && tc.name === 'core_get_module_provisioning' && typeof r.value?.healthTool === 'string') extend({ tools: [r.value.healthTool] });
    if (!r.isError && tc.name === 'core_create_instance') session.recipeId = null; // recette terminée
    if (r.isError) return finish('error', { error: 'tool_error', message: r.message }, durationMs);
    const verification = !def.readOnly && wfs.verify && r.value?.status !== 'nothing_to_do' ? await verify(def, tc.args ?? {}, r.value) : null;
    if (!verification) return finish('ok', r.value, durationMs);
    // Une opération en arrière-plan sous surveillance n'est pas un échec : elle est seulement en cours.
    if (!verification.ok && !verification.waiting) unresolved.set(failureKey, tc.name);
    part.verification = { ok: verification.ok, tool: verification.tool };
    return finish('ok', { result: r.value, verification }, durationMs);
  }

  /** Vérification après action (une par instance du lot) ; état non confirmé ⇒ attente programmée quand c'est possible. */
  async function verify(def, args, value) {
    const outcomes = await verifyInstances({ def, args, result: value, allowed, read, signal, ...wfs.verify });
    if (!outcomes.length) return null;
    const { tool, background = false } = outcomes[0];
    const pending = outcomes.filter((o) => !o.ok);
    // Opération en arrière-plan : l'état relu (terminé, réussi ou non) est rendu au modèle.
    const finished = background ? outcomes.filter((o) => o.ok).map(({ instanceId, state }) => ({ ...(instanceId ? { instanceId } : {}), state })) : [];
    const report = finished.length ? { finished } : {};
    if (!pending.length) return { ok: true, tool, ...report, message: background ? 'The operation is over. Read `finished` and report each real status: it may have failed.' : 'The new state was read back and confirmed.' };
    const wait = localTools?.get('copilot_wait_for');
    // En arrière-plan, chaque instance encore en cours a sa propre attente ; sinon une seule suffit.
    const watched = [];
    for (const o of wait ? (background ? pending : pending.slice(-1)) : []) {
      const res = await wait.handler({ tool: o.tool, args: o.args, condition: o.condition, instruction: `Confirm the result of ${def.name} and report it to the user.` }, { allowed }).catch(() => ({ error: 'tool_error' }));
      if (!res?.error) watched.push(o);
    }
    if (!watched.length) return { ok: false, tool, ...report, message: 'The expected state is NOT confirmed. Do not claim success: check again or tell the user.' };
    scheduled = true;
    if (!background) return { ok: false, tool, message: 'The expected state is NOT confirmed yet. A background wait is now active and will wake you up: say so, do not claim success, do not poll.' };
    const unwatched = pending.filter((o) => !watched.includes(o)).map((o) => o.instanceId);
    return { ok: false, waiting: true, tool, ...report, ...(unwatched.length ? { unwatched } : {}), message: `The operation is still running in the background. A wait is active and will wake you up with the result: tell the user, end your turn, do not poll.${unwatched.length ? ' No wait could be set for the `unwatched` instances: tell the user to check them.' : ''}` };
  }

  // Étapes préalables du workflow (conversation interactive seulement : elles interrogent l'utilisateur).
  if (interactive && localTools?.has('copilot_ask_user')) {
    const clarify = clarifyForm(intent, language);
    if (clarify) {
      const { value: answer } = await executeCall({ id: 'clarify', name: 'copilot_ask_user', args: clarify.form });
      messages[messages.length - 1].content += clarifyNote(answer?.answers, clarify.labels, language);
    }
    const plan = mode !== 'readonly' ? planOf(intent, language) : null;
    if (plan && localTools.has('copilot_update_tasks')) {
      await executeCall({ id: 'plan', name: 'copilot_update_tasks', args: { items: plan.tasks } });
      pendingPlan = plan;
      messages[messages.length - 1].content += plan.note;
    }
  }
  let failNudged = false; let activeConfig = chatConfig;

  for (;;) {
    if (signal?.aborted) { status = 'cancelled'; break; }
    awaitingSchema.clear(); // les outils chargés jusqu'ici partent avec leur schéma dans cette requête
    if (iterations > 0) lighten();
    const sent = requestCost({ system, messages, active, schemaOf });
    const llmTools = toLlmTools(active);
    const broken = failures >= MAX_CONSECUTIVE_FAILURES;
    // La correction d'un échec passé sous silence ne doit rien relancer (ni une action refusée) : sans outils.
    const allowTools = !broken && !failNudged && iterations < maxIter && llmTools.length > 0;
    let live = '';
    let r;
    const turnStart = Date.now();
    step('synthesis', 'running', { model: activeConfig.modelName });
    try {
      ({ result: r, config: activeConfig } = await chatWithRetry({
        provider: chatProvider, config: activeConfig, signal, streamed: () => !!live,
        request: { ctx, system, messages, tools: allowTools ? llmTools : [], onText: (t) => { live += t; emit('stream-chunk', { text: t }); } },
        onRetry: ({ code, model }) => step('synthesis', 'running', { model: model ?? activeConfig.modelName, code }),
      }));
    } catch (e) {
      if (live) parts.push({ type: 'text', text: live });
      if (signal?.aborted) { status = 'cancelled'; break; }
      step('synthesis', 'error', { model: activeConfig.modelName, durationMs: Date.now() - turnStart, code: e.code ?? 'LLM_ERROR' });
      throw e;
    }
    // Jamais sous 1 : certains fournisseurs ne comptent pas la part déjà en cache.
    if (allowTools && r.usage?.in > sent) tokenRatio = Math.min(2, r.usage.in / sent);
    usage.in += r.usage?.in ?? 0; usage.out += r.usage?.out ?? 0;
    if (!r.toolCalls.length || !allowTools) {
      const estimated = !r.usage?.out;
      step('synthesis', 'ok', { model: activeConfig.modelName, durationMs: Date.now() - turnStart, tokens: { in: r.usage?.in ?? 0, out: r.usage?.out || Math.ceil((r.text?.length ?? 0) / 4), estimated } });
    }
    if (r.text) { parts.push({ type: 'text', text: r.text }); finalText += (finalText ? '\n\n' : '') + r.text; }
    const truncated = r.stopReason === 'length' || r.stopReason === 'max_tokens';

    if (!r.toolCalls.length) {
      if (wfs.promiseGuard && !nudged && !scheduled && allowTools && SCHEDULERS.some((n) => active.has(n)) && promisesLater(r.text)) {
        nudged = true;
        messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: NO_SCHEDULE_NOTICE });
        iterations += 1;
        continue;
      }
      if (wfs.failureGuard && !failNudged && unresolved.size && !admitsFailure(r.text)) {
        failNudged = true;
        messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: failureNotice([...new Set(unresolved.values())]) });
        continue;
      }
      if (iterations >= maxIter) status = 'limit';
      if (truncated) status = 'truncated';
      break;
    }
    if (!allowTools) { if (!failNudged) status = 'limit'; break; } // le modèle insiste malgré l'absence d'outils

    messages.push({ role: 'assistant', content: r.text, toolCalls: r.toolCalls });
    // Les lectures consécutives déjà chargées partent ensemble ; tout autre appel est seul et sert de barrière (ordre préservé).
    const isRead = (tc) => { const d = active.get(tc.name); return !!d?.readOnly && !d.virtual; };
    const calls = r.toolCalls;
    for (let start = 0, end = 1; start < calls.length; start = end) {
      if (signal?.aborted) { status = 'cancelled'; break; }
      end = start + 1;
      if (isRead(calls[start])) while (end < calls.length && end - start < MAX_PARALLEL_READS && isRead(calls[end])) end += 1;
      if (end - start > 1) await loadInstances(); // une seule lecture de la liste pour tout le groupe
      // Tous les appels sont attendus même si l'un lève : aucun ne doit écrire dans `parts` après la fin du tour.
      const settled = await Promise.allSettled(calls.slice(start, end).map((tc) => executeCall(tc)));
      const thrown = settled.find((x) => x.status === 'rejected');
      if (thrown) throw thrown.reason;
      for (const [offset, { value: { message } }] of settled.entries()) {
        const tc = calls[start + offset];
        const notice = start + offset !== calls.length - 1 ? '' : failures >= MAX_CONSECUTIVE_FAILURES ? BROKEN_NOTICE : iterations + 1 >= maxIter ? LIMIT_NOTICE : '';
        messages.push({
          role: 'tool', toolCallId: tc.id, name: tc.name, ...message, content: message.content + notice,
          ...(message.shorten && notice ? { shorten: (max) => message.shorten(Math.max(200, max - notice.length)) + notice } : {}), // l'avis survit au raccourcissement
        });
      }
    }
    if (status === 'cancelled') break;
    iterations += 1;
  }
  const syn = steps.find((x) => x.step === 'synthesis');
  if (syn?.status === 'running') step('synthesis', 'cancelled', { model: activeConfig.modelName });
  return { status, text: finalText, iterations, toolsUsed, usage, specialist: specialist?.id ?? null };
}
