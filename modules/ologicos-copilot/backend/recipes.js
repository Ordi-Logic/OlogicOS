// Recettes (« playbooks ») : flux multi-étapes connus du Co-Pilote. Données pures, AUCUN nom de module métier :
// la correspondance produit → module (ex. « mariadb ») vient des `copilot.aliases` / `copilot.provisioning` déclarés par les manifestes
// et lus via `core_get_module_provisioning`.
export const RECIPES = Object.freeze({
  'provision-test-service': {
    id: 'provision-test-service',
    specialist: 'infra', // défaut ; `recipeIds` d'un spécialiste actif prime (attachRecipes)
    persistent: true, // reste active d'un tour à l'autre jusqu'à core_create_instance
    description: 'Deploy a throw-away service container (database, etc.) then register it as an instance of the matching OlogicOS module',
    // Détection de repli côté serveur (indépendante du modèle de routage) ; minuscules, sous-chaînes.
    triggers: [
      'environnement de test', 'environnement de dev', 'env de test', 'bac à sable', 'bac a sable', 'sandbox', 'instance de test', 'base de test',
      'test environment', 'dev environment', 'test database', 'test instance', 'spin up',
    ],
    tools: [
      'core_get_module_provisioning', 'core_generate_secret', 'core_get_module_schema', 'core_create_instance',
      'docker_manager_list_containers', 'docker_manager_deploy_container', 'docker_manager_inspect_container',
    ],
    steps: [
      'Recipe "provision-test-service" (multi-step request: do all the steps, in order, do not stop after the first one).',
      '1. Map the product named by the user (e.g. a database engine) to its OlogicOS module with `core_get_module_provisioning` {keyword}. If it returns an error, say which products can be provisioned (see `provisionable` modules in the list) and stop.',
      '2. `ologicos_list_instances`: pick the instance of the Docker module and note its `target.host` (the Docker host address). If there is none, tell the user to add one first.',
      '3. `docker_manager_list_containers`: choose a FREE host port (never one already published) and a unique container name such as "<product>-test".',
      '4. `core_generate_secret` once: the returned `secretref:` token goes verbatim wherever the plan puts `{secret}` (never invent or display a password).',
      '5. Announce the plan in a few lines (image, container name, host port → container port, volume, which module instance will be created), then call `docker_manager_deploy_container` with the plan image/env (secret variables flagged isSecret, token as value) and a named volume for `dataPath`. This needs human approval.',
      '6. `docker_manager_inspect_container` until the container is running (retry a few times; a database may need seconds to start).',
      '7. `core_create_instance` with the plan `instanceConfig` after replacing {host} by the Docker host, {port} by the published host port (as a number), {secret} by the same token and {name} by a clear name; this needs human approval.',
      '8. Verify with the plan `healthTool` (load it with copilot_request_tools if needed), then summarise: container, port, instance created, and that the password is stored encrypted and can be changed in the module settings.',
    ].join('\n'),
  },
});

export const RECIPE_IDS = Object.keys(RECIPES);

// ── Recettes personnalisées (gérées par l'admin, globales au module, jamais persistantes d'un tour à l'autre) ────────
export const RECIPE_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
export const CUSTOM_PREFIX = 'custom.';
export const MAX_CUSTOM_RECIPES = 30;
const TOOL = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const strList = (v, max, len, map = (x) => x) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && x.trim()).slice(0, max).map((x) => map(x.trim().slice(0, len)));

/** Valide le corps de `PUT /recipes/custom/:id` ; retourne { recipe } normalisé (champs inconnus supprimés) ou { error }. */
export function validateCustomRecipe(id, body) {
  if (!RECIPE_ID.test(String(id))) return { error: 'invalid_recipe_id' };
  const b = body && typeof body === 'object' ? body : {};
  if (b.description !== undefined && typeof b.description !== 'string') return { error: 'invalid_recipe' };
  if (b.enabled !== undefined && typeof b.enabled !== 'boolean') return { error: 'invalid_recipe' };
  for (const k of ['triggers', 'tools', 'steps']) if (b[k] !== undefined && !Array.isArray(b[k])) return { error: 'invalid_recipe' };
  const tools = [...new Set(strList(b.tools, 30, 64))];
  if (tools.some((t) => !TOOL.test(t))) return { error: 'invalid_recipe' };
  const steps = strList(b.steps, 20, 300);
  if (!steps.length) return { error: 'invalid_recipe' };
  return { recipe: {
    id, description: String(b.description ?? '').trim().slice(0, 240),
    triggers: [...new Set(strList(b.triggers, 20, 80, (x) => x.toLowerCase()))], tools, steps, enabled: b.enabled !== false,
  } };
}

/**
 * Recettes déclarées par les manifestes (`copilot.recipes`, lues via `core_list_recipes`) fusionnées aux recettes intégrées.
 * Le spécialiste est dérivé du module propriétaire (id puis catégorie) ; une recette intégrée garde son id en cas de collision.
 */
export function buildRecipes(declared = [], specialistOf = () => 'general', custom = []) {
  const out = { ...RECIPES };
  // Recettes personnalisées (admin) : après intégrées et modules (une collision garde l'existante), id exposé `custom.<slug>`.
  const own = (Array.isArray(custom) ? custom : []).filter((c) => c && c.enabled !== false && RECIPE_ID.test(String(c.id))).map((c) => ({
    id: `${CUSTOM_PREFIX}${c.id}`, moduleId: null, category: null, description: c.description, triggers: c.triggers, tools: c.tools, steps: c.steps,
  }));
  for (const r of [...(Array.isArray(declared) ? declared : []), ...own]) {
    if (!r || typeof r.id !== 'string' || out[r.id] || !Array.isArray(r.steps) || !Array.isArray(r.tools)) continue;
    out[r.id] = {
      id: r.id, moduleId: r.moduleId ?? null, specialist: specialistOf(r),
      description: String(r.description ?? '').slice(0, 240),
      triggers: (r.triggers ?? []).filter((t) => typeof t === 'string').map((t) => t.toLowerCase()),
      tools: r.tools.filter((t) => typeof t === 'string'),
      steps: [`Recipe "${r.id}" (follow the steps in order; any action that modifies something needs human approval; stop and report if a step fails).`,
        ...r.steps.filter((x) => typeof x === 'string').map((x, i) => `${i + 1}. ${x}`)].join('\n'),
    };
  }
  return out;
}

/** Recette dont un déclencheur figure dans le texte (repli sans modèle) : le déclencheur le plus long l'emporte ; null sinon. */
export function detectRecipe(text, recipes = RECIPES) {
  const t = String(text ?? '').toLowerCase();
  let best = null; let len = 0;
  for (const [id, r] of Object.entries(recipes)) {
    for (const k of r.triggers) if (k.length > len && t.includes(k)) { best = id; len = k.length; }
  }
  return best;
}

/** Rattache chaque recette à son spécialiste : `recipeIds` d'un spécialiste actif d'abord, sinon le spécialiste dérivé s'il est actif, sinon `general`. */
export function attachRecipes(recipes, specialists) {
  const active = new Map(specialists.filter((s) => s.enabled).map((s) => [s.id, s]));
  const out = {};
  for (const [id, r] of Object.entries(recipes)) {
    const owner = [...active.values()].find((s) => s.recipeIds?.includes(id));
    const fallback = active.has(r.specialist) ? r.specialist : 'general';
    out[id] = { ...r, specialist: owner?.id ?? fallback };
  }
  return out;
}
