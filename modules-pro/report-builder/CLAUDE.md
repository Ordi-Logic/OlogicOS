# report-builder (Report Studio)

Rapports multi-modules → archives figées → PDF/HTML/Markdown. Singleton ; routes sous `/instances/:id/…`. Détails : `docs/modules/report-builder.md`.

- **Données** : `templates`, `archives` (immuables : aucune route de modification sauf `deliveries[]` ; `DELETE` admin + job `prune`), `settings`. Ne PAS les déclarer dans `module.json › collections` (réservé aux métriques `metrics:read`).
- **Accès aux autres modules** : uniquement `ctx.mcp.callTool(…, { readOnly: true, modules })` et `ctx.metrics`. `backend/sources.js` = catalogue déclaratif : ajouter une source = une entrée de données, jamais de logique par module. Source en échec ⇒ bloc `unavailable`/`timeout` ; 502 seulement si TOUS échouent (rien d'archivé).
- **Moteur** (`engine.js`) : principal MCP borné aux modules du modèle ∩ `allowedModules`, toujours `readOnly` ; aucune erreur brute ni secret dans l'archive ; verrou par modèle (409).
- **Rendu unique** : `doc.js#buildDocument` alimente HTML/MD/PDF **et** l'UI (écran = papier = exports), uniquement depuis `templateSnapshot` + `resolvedData`. Couleurs « papier » : constantes `PAPER` (rgb) ou `--rb-*`, jamais d'hex.
- **Synthèse IA** : `ologicos_copilot_ask_diagnostic` (lecture seule) ; échec ⇒ `aiSummaryText: null`, jamais d'erreur.
- **Livraison** (`delivery.js`, `integrations:use`) : best-effort, ne fait jamais échouer le rapport ; résultat dans `archive.deliveries[]`. Impression réseau : AUCUN import de `printers`, PDF envoyé via `ctx.mcp.callTool('printers_submit_document', { modules:['printers'] })`.
- **Logo** : data-URI PNG/JPEG/SVG ≤ 100 Ko assaini (`validateLogo`), jamais d'URL distante (CSP + SSRF).
- **RBAC** : une archive n'est visible que si **tous** ses `modulesUsed` sont autorisés (`canSeeArchive`).
- **Section `database_query_report`** : l'extraction s'exécute dans le module de base (`modules/<x>-manager/backend/report.js`, outils `internal: true` + `readOnly`) ; les identifiants ne quittent jamais ce module. Lecture seule (garde lexical, paramétrage, transaction READ ONLY/annulée, liste blanche Mongo). Droits sur **chaque** module de base référencé ; handlers MCP : portée de `ctx.principal.modules`, jamais d'acteur `'*'`. L'aperçu auto n'interroge jamais les bases. Nouveau moteur = entrée dans `validate.js#DB_MODULES` + 2 outils internes.
- **MCP** : préfixe `report_builder_*` ; `report_builder_create_template` et `print_archive` sont `destructive`.
- **Tests** : `core/backend/src/report-builder*.test.js` (`-real`/`-database-real` : `TEST_MONGO_URI`, bases `ologicos_test_*` jetables), `modules-pro/report-builder/ui/report-builder.test.tsx`.
