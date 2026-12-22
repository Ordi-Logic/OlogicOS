# ologicos-copilot

Pipeline d'orchestration en 2 étapes. Détails (workflows, éditeur, recettes perso, spécialistes, réveils) : `docs/modules/ologicos-copilot.md`.

- **Routeur** (`backend/router.js`) : modèle léger + catalogue compact ; sortie JSON `{specialist, tools[], reasoning, confidence}` **intersectée** avec le catalogue déjà filtré par `buildCatalog` (politique admin, modules désactivés, lecture seule, RBAC). Max 8 outils ; les outils de découverte `BASE_TOOLS` (lecture seule) sont toujours chargés. Le routeur voit la session (4 derniers messages, outils déjà chargés).
- **Repli** (JSON invalide, délai, confiance < seuil, aucun outil valide) : spécialiste `general` + outils de base, code générique `INTENT_*`, jamais de texte brut du fournisseur, jamais bloquant.
- **Exécuteur** (`backend/agent.js`) : seuls les outils retenus (+ `copilot_request_tools`, budget 16) sont envoyés au modèle ; `executeCall` n'exécute que des outils de la map active. Outil hors map mais autorisé : chargé à la volée, exécuté si `readOnly`, sinon refusé (`tool_loaded_retry`). Approbation humaine, lecture seule, préflight (arguments + `instanceId` vérifiés AVANT approbation) et audit `tool-audit` s'appliquent toujours et ne sont pas configurables.
- **Session** : `conversation.sessionTools` (LRU 24) / `specialistIds` / `moduleIds` persistés par `runs.js` et réinjectés ; `active = BASE ∪ (session ∩ catalogue autorisé) ∪ routés`. Le catalogue est recalculé à chaque tour : la session ne contourne jamais les droits.
- **Dispatcher** (`unwrapDispatcherCall`) : `<module>` + `{tool,…}` réécrit vers l'outil réel, seulement s'il est autorisé et du module.
- **Instances dans le prompt** (`prompt.js`) : id/nom/hostname injectés à chaque tour (l'historique n'a pas les résultats d'outils ; sans cela le modèle invente les `instanceId`).
- **Spécialistes** (`specialists.js`) : prompt injecté AVANT les règles de sécurité, non surchargeables ; `general` ni désactivable ni supprimable ; clé API du modèle dédié scellée `ctx.crypto`, jamais renvoyée. Routes d'écriture admin.
- **Routeur / config** : réglages globaux au module (`/router`, admin) ; `intentApiKey` scellée, jamais renvoyée, conservée seulement si l'URL ne change pas ; la clé principale n'est jamais envoyée à un autre hôte.
- **Recettes** (`recipes.js`, données pures, aucun nom de module métier) : chargent des outils déjà autorisés, jamais de secret dans les étapes (`core_generate_secret`). Perso : admin, id `custom.<slug>`, jamais `persistent`, l'existante gagne en cas de collision.
- **Secrets d'approbation** (`approvalSecrets`) : retirés du schéma LLM et des arguments, saisis sur `ApprovalCard`, en mémoire uniquement (15 min), jamais persistés ni émis.
- **Autorisations de session** (`approvals.js`) : mémoire seule, 8 h, propriétaire seul, jamais pour un outil à `approvalSecrets` ; préflight/RBAC/politique inchangés ; audit `grant: true`.
- **Outils locaux** (`local-tools.js`, `copilot_*`) : ne touchent jamais l'infrastructure, hors routage, jamais exposés à `ologicos_copilot_ask_diagnostic`.
- **Réveils** (`followups.js`) : à l'échéance l'utilisateur est relu par `ctx.users.resolve` (droits courants) ; pré-approbation `actions[]` par le propriétaire seulement, une fois, à arguments identiques ; pas de `copilot_remember`/`forget` pendant un réveil.
- **Appels groupés** (`instanceIds`) : préflight valide TOUTES les références, UNE carte pour le lot.
- **Mémoire** : par `userId`, injectée comme donnée non fiable. **Questions** : jamais de champ secret.
- **Workflows** (`backend/workflow/`) : graphe JSON validé strictement côté serveur (`schema.js`, sans cycle, aucun chemin ne contourne l'exécuteur). Un workflow ne fait que choisir/restreindre/enchaîner : `alwaysTools` et spécialiste imposé restent intersectés avec le catalogue ; sélection conversation → instance → intégré `default`, `resolveWorkflow` ne bloque jamais. Exécution à blanc (`POST /workflows/test`) : un seul appel au routeur, aucun outil, rien de persisté. L'éditeur n'invalide rien lui-même : le serveur est l'autorité.
- **Télémétrie** : `ologicos-copilot.pipeline-step` ; aucun secret (`redactDeep`/`boundedJson`).
- **Tests** : `cd core/backend && node --test src/ologicos-copilot.test.js src/ologicos-copilot-workflow.test.js` · `cd core/frontend && npx vitest run ../../modules/ologicos-copilot`.
