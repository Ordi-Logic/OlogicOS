# MySQL / MariaDB Manager (`mysql-manager`)

Supervision et administration de serveurs **MySQL 8.0 → 9.x** et **MariaDB 10.5 → 11.x** (multi-instance) : connexions, QPS, InnoDB Buffer Pool Hit
Ratio, verrous InnoDB bloquants, requêtes longues, processus (`KILL QUERY` / `KILL CONNECTION`), réplication / Galera, fragmentation des tables
(`ANALYZE` / `OPTIMIZE TABLE`), explorateur de bases et console SQL **en lecture seule garantie par le moteur**.

Le moteur (MySQL ou MariaDB) est **détecté à chaque connexion** (`SELECT VERSION()` + `@@version_comment`) ; les requêtes qui diffèrent sont isolées
dans `backend/queries.js` (verrous : `performance_schema.data_lock_waits` côté MySQL, `information_schema.INNODB_LOCK_WAITS` côté MariaDB ;
`SHOW REPLICA STATUS` avec repli sur `SHOW SLAVE STATUS`, supprimé de MySQL 8.4).

## Compte recommandé (moindre privilège)
```sql
CREATE USER 'ologicos_monitor'@'%' IDENTIFIED BY '…';
GRANT PROCESS, REPLICATION CLIENT ON *.* TO 'ologicos_monitor'@'%';      -- processlist complète, INNODB_TRX, SHOW REPLICA STATUS
GRANT SELECT ON performance_schema.* TO 'ologicos_monitor'@'%';          -- MySQL : data_lock_waits (arbre de blocage)
GRANT SELECT ON app.* TO 'ologicos_monitor'@'%';                          -- une fois par base à explorer / interroger
-- Tuer les threads d'autres comptes : MySQL  GRANT CONNECTION_ADMIN ON *.* … ; MariaDB  GRANT CONNECTION ADMIN ON *.* … (10.5.2+) ou SUPER.
-- ANALYZE / OPTIMIZE TABLE : GRANT SELECT, INSERT ON app.* (exigé par ces commandes).
```
**Jamais de `SUPER`/`ALL` si on peut l'éviter.** Sans `PROCESS`, la liste des processus est limitée au compte lui-même ; sans accès à la vue de
verrous, les transactions en `LOCK WAIT` sont listées « sans bloqueur connu ».

## Configuration d'instance
`instanceName`, `host`, `port` (3306), `defaultDatabase` (vide = tout le serveur), `username`, `password` (chiffré AES-256-GCM, masqué),
`sslEnabled` (false), `ignoreSslErrors` (true), `allowWriteQueries` (défaut **false**), `pollingIntervalSec` (30, 10–3600), seuils
`connectionsWarnPct` (80), `blockWarnSec` (10), `cacheWarnPct` (90). « Tester la connexion » appelle `POST /api/modules/mysql-manager/test-connection`
(admin) : moteur détecté, version, nom d'hôte, `read_only`, uptime, bases. Le mot de passe enregistré n'est réutilisé que si hôte, port et compte
n'ont pas changé.

## Garanties de la console SQL
Lecture seule (défaut, ou `allowWriteQueries=false`) :
1. **Analyse lexicale** (`backend/sqlscan.js`) : une seule instruction `SELECT/WITH/VALUES/TABLE/SHOW/EXPLAIN/DESCRIBE`, pas de `INTO` (`OUTFILE`,
   `DUMPFILE`, variables), pas de `FOR UPDATE/SHARE`, pas de commentaire exécutable `/*! … */` / `/*M! … */`, et refus des fonctions utilisables
   *même en transaction read-only* (`SLEEP`, `BENCHMARK`, `GET_LOCK`, `LOAD_FILE`, `SYS_EXEC`, `NEXTVAL`…, y compris entre backticks).
2. **Moteur** (connecteur `mysql`) : `SET SESSION TRANSACTION READ ONLY` → `START TRANSACTION READ ONLY` → requête → `ROLLBACK` → retour en
   `READ WRITE` — **une commande par aller-retour** (jamais de concaténation `a; b`), `multipleStatements` désactivé dans le driver (une seule
   instruction possible), `sql_select_limit` borne les lignes lues côté serveur. Si le nettoyage échoue, la connexion est détruite.
3. Timeout moteur **15 s** : `max_execution_time` (MySQL, ms) ou `max_statement_time` (MariaDB, s), plus un chien de garde applicatif ; 500 lignes
   max (100 pour l'outil MCP).

Écriture (`allowWriteQueries=true`) : **admin uniquement**, une instruction par exécution, audit par empreinte (jamais le texte SQL). Jamais
disponible depuis MCP.

*Limite connue* : un serveur configuré en `sql_mode=NO_BACKSLASH_ESCAPES` change le sens de `\` dans les littéraux ; le scanner suppose le mode par
défaut. La garantie reste portée par le moteur (transaction `READ ONLY`, une seule instruction) et par le compte à moindre privilège.

## Pool de connexions
Un pool `mysql2/promise` **par instance** : `connectionLimit: 3`, `idleTimeout: 30000`, `connectTimeout: 8000`. La base se choisit par `USE`
ponctuel (nom validé puis quoté) ; pool fermé après 30 s d'inactivité. Les threads du pool de OlogicOS sont masqués de la liste des processus et
**protégés** contre `KILL`.

## Collecte
Toutes les `pollingIntervalSec` : `SHOW GLOBAL STATUS/VARIABLES` (connexions, `Threads_running`, `Questions` → QPS, `Slow_queries`, trafic), hit
ratio InnoDB `(1 − reads / read_requests) × 100` (cumulé pour l'affichage, **fenêtre récente** pour l'alerte, au moins 1000 lectures), processlist,
`INNODB_TRX`, réplication, Galera (`wsrep_*`). Toutes les 5 min : inventaire des bases (`SCHEMATA` ⟕ `TABLES`) et top tables (taille, `DATA_FREE`).
Sous MySQL 8, `information_schema.TABLES` est mis en cache 24 h : les requêtes d'inventaire portent `SET_VAR(information_schema_stats_expiry=0)`.
`DATA_FREE` d'un tablespace partagé reflète tout le tablespace : lire la fragmentation avec prudence hors `innodb_file_per_table`.

## Événements
`mysql-manager.connections-high` / `.connections-recovered` (> 80 % de `max_connections`), `.locks-blocking` / `.locks-cleared` (transaction en
`LOCK WAIT` > 10 s), `.cache-low-hit-ratio` / `.cache-recovered` (< 90 %), `.metrics`, `.down`, `.recovered`, `.action` (audit, persisté).

## Outils MCP
| Outil | Type |
|---|---|
| `mysql_manager_get_server_health` | `readOnly` |
| `mysql_manager_get_active_processes_and_locks` | `readOnly` (littéraux SQL masqués) |
| `mysql_manager_inspect_schema` (`database?`, `table?`) | `readOnly` |
| `mysql_manager_run_readonly_query` (`database`, `sql`) | `readOnly`, toujours `START TRANSACTION READ ONLY`, 100 lignes |
| `mysql_manager_kill_process` (`processId`, `killType`: `query` \| `connection`) | **`destructive`** : validation humaine ; `system user`, `event_scheduler`, threads `Daemon` et threads du pool refusés ; audité |

## Export `mariadb-dump` / `mysqldump` (optionnel)
`POST /api/modules/mysql-manager/instances/:id/databases/:db/dump` (admin, audité) → flux `.sql.gz` (`--single-transaction --routines --triggers
--events`, 10 min / 2 Gio max, `spawn` sans shell, mot de passe par `MYSQL_PWD`, jamais en argv). Binaire choisi selon le moteur détecté. Réponse
**501 `UNAVAILABLE`** si aucun des deux n'est installé sur l'hôte du backend ; l'image Docker (`docker/Dockerfile.backend`) embarque `mariadb-client` (`mariadb-dump`, `mysqldump`). API seule : pas de bouton dans l'interface.

## Tests
`npm test -w @ologicos/module-mysql-manager` (module, faux connecteur) · `cd core/backend && node --test ../../modules-pro/mysql-manager/test/mysql-manager.test.js src/connectors/mysql.test.js`
(chargeur réel, HTTP, MCP) · `npm test -w @ologicos/frontend` (UI, i18n, pas de hex).

### Test d'intégration contre un vrai MySQL / MariaDB (opt-in)
`modules-pro/mysql-manager/test/mysql-real.test.js` : détection du moteur, catalogue de requêtes, lecture seule imposée par le moteur, timeout, verrous réels
+ `KILL`, explorateur, `ANALYZE`/`OPTIMIZE`, pool borné. Ignoré sans `TEST_MYSQL_URI`.
```bash
TEST_MYSQL_URI=mysql://root:pw@127.0.0.1:3306 node --test modules-pro/mysql-manager/test/mysql-real.test.js
```
Ne crée et ne supprime que la base `ologicos_test_<aléa>`. Le compte doit pouvoir créer une base, voir tous les threads et en tuer.

## Sauvegarde (outil MCP `mysql_manager_backup_database`)

Écrit un `mysqldump`/`mariadb-dump` (.sql.gz) dans un dépôt du gestionnaire de stockage (`storage` ou `backupStorage` de l'instance, dossier `path`/`backupPath`). Droits : ceux du dépôt pour l'appelant (opérateur/IA).

La sauvegarde est **asynchrone** : si elle dépasse ~20 s, l'outil renvoie un `backupId` (statut `running`) à suivre avec `mysql_manager_get_backup_status` (`done`, `failed`, `interrupted` après redémarrage). Une seule sauvegarde active par base ; 2 en parallèle par module ; historique dans la collection `backups` de l'instance.
