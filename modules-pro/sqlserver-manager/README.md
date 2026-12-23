# sqlserver-manager

Supervision, performance (DMV), sauvegardes, maintenance d'index, activité/blocages, SQL Server Agent et console T-SQL pour des instances **Microsoft SQL Server 2016+** (Express → Enterprise, Windows ou Linux). Une instance = une connexion SQL Server.

- **Connexion** : `ctx.connectors.mssql` uniquement (connecteur cœur `core/backend/src/connectors/mssql.js`, pilote `mssql`/`tedious`). Un `ConnectionPool` par (hôte, port ou instance nommée, compte, base, TLS) ; fermeture après inactivité ; la base se choisit par le pool, jamais par un `USE`. `sqlInstance` (instance nommée) remplace le port (résolution SQL Server Browser, UDP 1434).
- **Lecture seule** : `readOnlyMode` (défaut `true`) ; tout sauf `false` explicite est traité comme lecture seule (`assertWritable`, `backend/routes.js`). Écritures : `ALTER INDEX` (Reorganize/Rebuild), `KILL`, démarrage d'un job, console en lecture-écriture (admin) — toutes auditées (`sqlserver-manager.action`, jamais le texte SQL : empreinte seulement).
- **Injection** : les valeurs sont toujours paramétrées. Les identifiants de `ALTER INDEX` sont validés (regex), **résolus dans le catalogue** (`sys.indexes/objects/schemas`) puis quotés par `QUOTENAME()` côté serveur ; `KILL` n'interpole qu'un entier validé (> 50, confirmation `confirm == spid`, jamais le compte de supervision).
- **Console T-SQL** (`backend/tsql.js`) : tokenizer (commentaires imbriqués, littéraux, `[ident]`). En lecture seule : une seule instruction `SELECT`/`WITH`, aucun mot-clé de modification/exécution/transaction (même sans `;`), exécutée dans une transaction **annulée**, `LOCK_TIMEOUT` 5 s, 1000 lignes (UI) / 50 (MCP). Défense en profondeur : la vraie barrière est un compte à moindre privilège.
- **Collecte** (`backend/collect.js`, `queries.js`) : santé/mémoire/CPU/PLE/batch requests (delta)/sessions/blocages à chaque cycle ; sauvegardes + jobs Agent toutes les 60 s ; occupation interne des fichiers toutes les 5 min (un pool par base). Pas d'alerte PLE dans les 5 min suivant le démarrage ; pas d'alerte de sauvegarde si `msdb` est illisible ou si la base est plus jeune que le seuil.
- **Événements** : `sqlserver-manager.{metrics,down,recovered,database-offline,database-recovered,blocking,blocking-cleared,ple-low,ple-recovered,backup-overdue,backup-recovered,job-failed,job-recovered,action}` (transitions seulement ; T-SQL expurgé des littéraux ; aucun secret).
- **Outils MCP** (tous `readOnly`, `instanceId` injecté par le cœur) : `sqlserver_manager_get_instance_health`, `…_check_blocking_sessions`, `…_get_index_fragmentation`, `…_get_failed_jobs`, `…_run_readonly_select` (toujours en lecture seule, 50 lignes max, bases système refusées). Le nom suit la règle `<id_avec_underscores>_<action>` (et non `mssql_*`).
- **Droits SQL du compte** (moindre privilège) :
  ```sql
  GRANT VIEW SERVER STATE, VIEW ANY DEFINITION TO [ologicos_monitor];
  GRANT VIEW DATABASE STATE TO [ologicos_monitor];                 -- dans chaque base (index physical stats)
  USE msdb; CREATE USER [ologicos_monitor] FOR LOGIN [ologicos_monitor];
  ALTER ROLE db_datareader ADD MEMBER [ologicos_monitor];          -- backupset
  ALTER ROLE SQLAgentReaderRole ADD MEMBER [ologicos_monitor];     -- sysjobs / sysjobhistory
  -- uniquement si readOnlyMode = false :
  ALTER ROLE SQLAgentOperatorRole ADD MEMBER [ologicos_monitor];   -- sp_start_job
  GRANT ALTER ANY CONNECTION TO [ologicos_monitor];                -- KILL
  ```
- **Tests** : `npm test -w @ologicos/module-sqlserver-manager` (faux connecteur, sans SQL Server) ; `node --test core/backend/src/connectors/mssql.test.js modules-pro/sqlserver-manager/test/sqlserver-manager.test.js` ; `npm test -w @ologicos/frontend -- sqlserver-manager`.
- **Non validé sur un vrai serveur** : toutes les requêtes DMV (écrites pour 2016+ selon la documentation), `RING_BUFFER_SCHEDULER_MONITOR` sur Linux, `sys.dm_server_services` (état de l'Agent), `ALTER INDEX … ONLINE` selon l'édition/type d'index, `KILL` et `sp_start_job` avec les rôles ci-dessus, instance nommée via SQL Browser.

## Sauvegarde (outil MCP `sqlserver_manager_backup_database`)

Exécute `BACKUP DATABASE … WITH CHECKSUM` ; le fichier `.bak` reste **sur le serveur SQL** (dossier `path`, sinon `backupPath` de l'instance, sinon dossier de sauvegarde par défaut de SQL Server). Aucune copie vers le stockage du système. Le compte SQL doit avoir le droit BACKUP DATABASE et le service SQL Server l'accès en écriture au dossier. Bases système refusées.

La sauvegarde est **asynchrone** : si elle dépasse ~20 s, l'outil renvoie un `backupId` (statut `running`) à suivre avec `sqlserver_manager_get_backup_status` (`done`, `failed`, `interrupted` après redémarrage). Une seule sauvegarde active par base ; 2 en parallèle par module ; historique dans la collection `backups` de l'instance.
