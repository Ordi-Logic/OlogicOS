# CLAUDE.md — module `postgres-manager`

Conventions locales (en plus du CLAUDE.md racine, qui prime).

- **Aucun pilote ici** : tout passe par `ctx.connectors.pg` (`core/backend/src/connectors/pg.js`). `withPool(target, fn)` fournit
  `{ query, readOnlyQuery, utility }` ; `query(text, $values, opts)` ; `readOnlyQuery(text, opts)` pour tout SQL d'origine utilisateur ;
  `utility('VACUUM (ANALYZE) "s"."t"')` pour la maintenance (motif strict côté connecteur).
- **SQL d'origine utilisateur** (console, MCP, aperçu de table) : toujours `prepareReadOnly()` (`sqlscan.js`) puis `readOnlyQuery`. Ne jamais
  concaténer `BEGIN READ ONLY; …` ni appeler `client.query({ text, values: [] })` (protocole simple = instructions multiples).
- **Écriture par l'IA** : `postgres_manager_run_write_query` (`destructive: true`) exige `allowWriteQueries === true` sur l'instance ET `confirm: true` ; audité (`query.write`, empreinte, jamais le SQL). `run_readonly_query` reste toujours en lecture seule.
- **Identifiants** (schéma, table) : jamais interpolés tels quels — `RESOLVE_RELATION` (paramétrée) prouve l'existence, puis `quoteIdent` sur les noms renvoyés.
- **Catalogue compatible 13 → 17+** : n'ajouter que des vues/colonnes présentes en 13 (pas de `pg_stat_io`, `query_id`, `pg_stat_checkpointer`,
  `pg_stat_database.session_*`) ; `queries.js` est testé pour cela. Compteurs 64 bits castés en `float8`.
- **Erreurs** : codes uniquement (`AUTH`, `TIMEOUT`, `PERMISSION`, …) ; jamais le message brut du serveur. SQL exposé aux événements/MCP via `redactSql`.
- **Événements** `postgres-manager.<nom>` (déclarés dans `module.json`, traduits `events.<nom>`). Alerte + `…-recovered` : mémoire d'état dans `collect.js`.
- **Outil MCP destructif** : `destructive: true` (la clé `dangerous` n'existe pas). Pas d'outil `list_instances`.
- **UI** : seulement `react`, `react-i18next`, `@ologicos/sdk` ; jetons `hud-*` ; aucune couleur hexadécimale ; textes dans `locales/{fr,en}.json`.
  La coloration SQL est maison (`ui/sqlHighlight.ts`), sans dépendance.
