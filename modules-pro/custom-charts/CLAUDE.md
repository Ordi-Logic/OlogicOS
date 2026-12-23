# custom-charts

Tableaux de graphiques composites multi-modules ; 1 instance = 1 tableau (`mod_custom_charts_boards`), 1–6 graphiques × 1–6 séries.

- **Métriques d'autres modules** : uniquement `ctx.metrics` (`metrics:read`) : collections déclarées dans `module.json › collections`, lecture seule, `maxTimeMS` 5 s, `$out/$merge/$lookup/$function` refusés. Jamais `ctx.db` sur une collection étrangère.
- **Séries base de données** (`dbSource.js`, permission `mcp:invoke`) : `series.db = { database, query, timeField, valueField? }` avec `moduleId` = module BD (postgres/mysql/sqlserver/mongodb). Lecture seule via les outils internes `<module>_report_extract` / `_report_introspect` (comme report-builder), lignes agrégées par intervalle sur la grille commune, cache 30 s ; routes `/db-sources`. Jamais d'accès direct à une base.
- **Chemins** (`paths.js`) : `totals.cpu`, `nodes[pve1].cpu`, `probe:<id>` parsés en AST → `$getField`/`$filter` ; aucune interpolation de chaîne dans un pipeline.
- **Agrégation** (`query.js`) : `$match → $project → $group` (`$dateTrunc`), grille commune, `fill`, `valeur*multiplier+offset` ; `partial: true` si l'historique (TTL source, 7 j) est plus court que la fenêtre.
- **Sondes** (`probes.js`) : événement bus (`eventName` + `jsonPath` + filtre) → `mod_custom_charts_series` (TTL 30 j) ; pour les modules sans `samples` (Home Assistant).
- **Couleurs** : `series-1…6` (`--hud-series-N`), aucun hex.
- **RBAC** : `viewerWrite: true` (`POST /query` = lecture) ; mutations `admin|operator` ; `allowedModules` filtre catalogue, modèles, requêtes (`canReadFor`) ; `create_or_add_chart` valide chaque série contre le catalogue.
- **MCP** : `custom_charts_list_boards` (tous les tableaux ; `instanceId` = n'importe quelle instance), `get_board_data`, `create_or_add_chart` (6 max), `get_catalog` (readOnly), `create_configured_dashboard` (`destructive`, `noInstance`, `instances:manage` : valide TOUT avant d'écrire, rollback de l'instance si échec), `add_charts_to_instance` (`destructive`). `layout.js` : `stat`→`stat-sparkline`, pie/donut refusés, 1 seuil par série, grille par ordre + `gridSpan` 1|2.
- **Modèles** (`templates.js`) : données déclaratives résolues contre le catalogue réel.
- **Tests** : `modules-pro/custom-charts/test/custom-charts{,-real}.test.js` (`TEST_MONGO_URI`, bases `ologicos_test_*` jetables), `modules-pro/custom-charts/ui/custom-charts.test.tsx`.
