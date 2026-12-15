// Recettes (« playbooks ») : flux multi-étapes connus du Co-Pilote. Données pures, AUCUN nom de module métier :
// la correspondance produit → module (ex. « mariadb ») vient des `copilot.aliases` / `copilot.provisioning` déclarés par les manifestes
// et lus via `core_get_module_provisioning`.
export const RECIPES = Object.freeze({
  'provision-test-service': {
    id: 'provision-test-service',
    specialist: 'infra',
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

/** Recette dont un déclencheur figure dans le texte (repli sans modèle) ; null sinon. */
export function detectRecipe(text) {
  const t = String(text ?? '').toLowerCase();
  return RECIPE_IDS.find((id) => RECIPES[id].triggers.some((k) => t.includes(k))) ?? null;
}
