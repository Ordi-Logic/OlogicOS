# CLAUDE.md — module `mysql-manager`

Conventions locales (en plus du CLAUDE.md racine, qui prime).

- **Aucun pilote ici** : tout passe par `ctx.connectors.mysql` (`core/backend/src/connectors/mysql.js`, `mysql2/promise`, pool borné `connectionLimit: 3`).
  `withPool(target, fn)` fournit `{ query, userQuery, utility, kill, ownThreadIds }` ; `query(sql, [valeurs ?])` pour le SQL interne,
  `userQuery(sql, { readOnly, database })` pour tout SQL d'origine utilisateur, `utility('ANALYZE|OPTIMIZE TABLE `db`.`t`')` (motif strict), `kill(id, 'query'|'connection')`.
- **SQL d'origine utilisateur** (console, MCP, aperçu de table) : toujours `prepareReadOnly()` (`sqlscan.js`) puis `userQuery({ readOnly: true })`
  (SET SESSION TRANSACTION READ ONLY → START TRANSACTION READ ONLY → requête → ROLLBACK, commandes envoyées séparément ; jamais de concaténation `a; b`).
  Écriture : uniquement `allowWriteQueries === true` ET rôle `admin` (route), ou via l'outil MCP `mysql_manager_run_write_query` (`destructive: true`, `confirm: true`, validation humaine, audité par empreinte). `run_readonly_query` reste toujours en lecture seule.
- **Identifiants** (base, table) : jamais interpolés tels quels — `RESOLVE_DB`/`RESOLVE_TABLE` (paramétrées) prouvent l'existence, puis `quoteIdent` (backticks) sur les noms renvoyés.
- **MySQL ≠ MariaDB** : écarts isolés dans `queries.js` (`lockWaits(flavor)`, `replicaStatus`) et `client.js` (`detectEngine`, `preferReplicaSyntax`).
  MySQL 8.4 a supprimé `SHOW SLAVE STATUS` ; `information_schema.TABLES` est mis en cache 24 h sous MySQL 8 (d'où `SET_VAR(information_schema_stats_expiry=0)`).
- **KILL** : id validé, rejoué en `confirm`, relu dans PROCESSLIST ; `system user`, `event_scheduler`, `Daemon` et les threads du pool de OlogicOS sont refusés.
- **Erreurs** : codes uniquement (`AUTH`, `TIMEOUT`, `PERMISSION`, …) ; jamais le message brut du serveur. SQL exposé aux événements/MCP via `redactSql`.
- **Événements** `mysql-manager.<nom>` (déclarés dans `module.json`, traduits `events.<nom>`). Alerte + `…-recovered`/`-cleared` : mémoire d'état dans `collect.js`.
- **Outil MCP destructif** : `destructive: true` (la clé `dangerous` n'existe pas). Pas d'outil `list_instances`.
- **UI** : seulement `react`, `react-i18next`, `@ologicos/sdk` ; jetons `hud-*` ; aucune couleur hexadécimale ; textes dans `locales/{fr,en}.json`.
