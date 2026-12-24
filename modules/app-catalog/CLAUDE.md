# Module `app-catalog` — Catalogue d'applications
Singleton de `modules/`, permission `deployments:manage` (`ctx.deployments` = façade du moteur `core/backend/src/instances/deploy*.js`). Détails : `docs/catalogue-applications.md`.

- **Rôle** : liste, recettes personnalisées, historique, interface, éditeur, MCP. Il n'exécute rien et ne voit jamais un secret : tout passe par `ctx.deployments`.
- **Sources** (`backend/catalog.js`) : `module:<id>` (manifeste si le module est chargé, sinon `recipes/modules.json`), `builtin:<id>` (`recipes/builtin.json`), `custom:<uuid>` (base). `recipes/modules.json` est **généré** par `npm run catalog` (les trois sous-modules présents) : ne pas l'éditer.
- **Garde-fous** (`backend/recipe-check.js`) : à l'enregistrement ET au lancement. Secrets SSH seulement vers un champ secret de `instanceMap` ; aucun secret dans `url`/`username` ; le YAML Compose ne contient jamais de `{{…}}`.
- **Écriture d'une recette = admin** (exécutée en root) ; `rev` obligatoire en `PUT` ; pas d'outil MCP d'écriture. Le déploiement envoie `recipeId` + `rev`, jamais le contenu.
- **Module lié absent** : déploiement permis, `createInstance` ignoré, secrets générés au coffre de l'appelant. `allowedModules` du module lié n'est exigé que pour créer l'instance.
- **Collections** : `recipes`, `deployments` (300 derniers, sans secret ; « en cours » au démarrage → `INTERRUPTED`).
- **UI** : `ui/editor/model.ts` = fonctions pures (renommage propagé, correspondance proposée, import/export). Ouverture depuis un autre écran : `useAppDeployer().open(moduleId)` du SDK (`ui.appDeployer`), reçue par `useWorkspaceHandoff` (`app`).
- **Ajouter une application intégrée** : une entrée dans `recipes/builtin.json` ; le test vérifie schéma, cohérence et aperçu.
