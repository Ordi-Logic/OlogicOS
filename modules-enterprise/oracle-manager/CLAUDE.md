# CLAUDE.md — module `oracle-manager`

Conventions locales (en plus du CLAUDE.md racine, qui prime).

- **Aucun pilote ici** : tout passe par `ctx.connectors.oracle` (`core/backend/src/connectors/oracle.js`, paquet npm `oracledb`, mode Thin, pool borné `poolMax: 3`).
  `withPool(target, fn)` fournit `{ query, userQuery, kill }` ; `query(sql, binds)` pour le SQL interne (`queries.js`), `userQuery(sql, { readOnly, maxRows, binds })` pour le SQL d'origine utilisateur, `kill(sid, serial)`.
  Ne jamais installer le paquet npm `node-oracledb` (utilitaire tiers abandonné) : le driver officiel s'appelle `oracledb`.
- **SQL d'origine utilisateur** (console, MCP, rapports) : toujours `checkReadOnly()` (`sql.js`, tokenizer : SELECT/WITH seul, une instruction, ni `@lien`, ni `DBMS_*`/`UTL_*`, ni `FOR UPDATE`) puis `userQuery({ readOnly: true })`
  (`SET TRANSACTION READ ONLY` → requête → ROLLBACK, commandes séparées). Écriture : `readOnlyMode === false` ET rôle `admin` (route), ou outil MCP `oracle_manager_run_write_query` (`destructive: true`, `confirm: true`, audité par empreinte) ; `checkWrite()` refuse PL/SQL, `ALTER SYSTEM|DATABASE|USER`, `DROP USER|DATABASE`, `GRANT`, etc.
- **Limite connue** : un PL/SQL en transaction autonome n'est pas borné par `READ ONLY` → documenter/exiger un compte de supervision sans droit d'écriture (`CREATE SESSION` + `SELECT_CATALOG_ROLE`).
- **Casse Oracle** : les colonnes renvoyées par le driver sont en MAJUSCULES (alias en MAJUSCULES dans `queries.js`). Identifiants (schéma, table) : jamais interpolés tels quels — prouvés par `all_tab_columns` (`report.js`) puis `quoteIdent` (guillemets doubles).
- **Une connexion = une base** : le champ « database » des rapports/graphiques vaut le nom de service (ou SID) ; « schéma » = propriétaire (`owner`). Schémas système masqués (`SYSTEM_SCHEMAS`).
- **KILL** : `sid` validé, rejoué en `confirm`, relu dans `v$session` (`type = 'USER'`) ; la session du compte de supervision est refusée. RAC : non géré (v$ et non gv$).
- **Fédération** : `federation.database` (`engine: oracle`, `serviceKey`/`sidKey`/`tlsKey`) ; le web-server ne gère pas encore Oracle (réponse `DB_UNAVAILABLE`).
- **Erreurs** : codes uniquement (`AUTH`, `TIMEOUT`, `PERMISSION`, …) ; jamais le message brut. SQL exposé aux événements/MCP via `redactSql`.
- **Événements** `oracle-manager.<nom>` (déclarés dans `module.json`, traduits `events.<nom>`). Alerte + `…-recovered`/`-cleared` : mémoire d'état dans `collect.js`.
- **Délégable aux satellites** : aucune `permissions` déclarée ; la base doit être joignable depuis le site du satellite.
- **UI** : seulement `react`, `react-i18next`, `@ologicos/sdk` ; jetons `hud-*` ; aucune couleur hexadécimale ; textes dans `locales/{fr,en}.json`.
