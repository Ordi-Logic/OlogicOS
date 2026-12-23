# PostgreSQL Manager (`postgres-manager`)

Supervision et administration de serveurs **PostgreSQL 13 → 17+** (multi-instance) : connexions, Cache Hit Ratio, verrous bloquants,
requêtes longues, sessions (annuler / terminer), réplication, extensions, tables à fort taux de lignes mortes (`VACUUM ANALYZE`),
explorateur de schémas et console SQL **en lecture seule garantie par le moteur**.

## Compte PostgreSQL recommandé (moindre privilège)
```sql
CREATE ROLE ologicos_monitor LOGIN PASSWORD '…';
GRANT pg_monitor TO ologicos_monitor;           -- pg_stat_*, SHOW, sessions des autres rôles
GRANT CONNECT ON DATABASE app TO ologicos_monitor;   -- une fois par base à superviser
GRANT USAGE ON SCHEMA public TO ologicos_monitor;    -- + SELECT sur les tables à explorer
-- Pour terminer/annuler des sessions d'autres rôles : GRANT pg_signal_backend TO ologicos_monitor;
-- Pour VACUUM / REINDEX : le compte doit être propriétaire des tables (ou superuser).
```
**Pas de superuser.** La garantie « lecture seule » repose d'abord sur le moteur (voir ci-dessous) ; un rôle sans droits d'écriture est la
dernière barrière si un contournement existait un jour.

## Configuration d'instance
`instanceName`, `host`, `port` (5432), `defaultDatabase` (`postgres`), `username`, `password` (chiffré AES-256-GCM, masqué), `sslMode`
(`disable|prefer|require|verify-ca`), `allowWriteQueries` (défaut **false**), `pollingIntervalSec` (30, 10–3600), seuils `connectionsWarnPct`
(80), `blockWarnSec` (10), `cacheWarnPct` (90). Le bouton « Tester la connexion » appelle `POST /api/modules/postgres-manager/test-connection`
(admin) : version exacte, rôle primaire/standby, uptime, bases détectées. Le mot de passe enregistré n'est réutilisé que si hôte, port et compte
n'ont pas changé.

`sslMode` : `prefer` tente TLS puis retombe en clair si le serveur ne le propose pas (jamais sur une erreur d'authentification) ; `require` chiffre
sans vérifier le certificat ; `verify-ca` vérifie l'autorité (CA du système) mais pas le nom d'hôte, comme libpq.

## Garanties de la console SQL
Lecture seule (défaut, ou `allowWriteQueries=false`) :
1. **Analyse lexicale** (`backend/sqlscan.js`) : une seule instruction `SELECT/WITH/VALUES/TABLE/EXPLAIN/SHOW`, pas de CTE modifiante,
   pas de `SELECT INTO`, et refus des fonctions utilisables *même en transaction read-only* (`pg_terminate_backend`, `pg_read_file`,
   `lo_import`, `dblink`, `set_config`, `pg_sleep`, `query_to_xml`…, y compris quotées `"nom"(…)` ou qualifiées).
2. **Moteur** (connecteur `pg`) : `BEGIN READ ONLY`, timeouts locaux, la requête, `ROLLBACK`, `DISCARD ALL` — **une commande par aller-retour**
   (une concaténation `BEGIN READ ONLY; …` laisserait `COMMIT; …` sortir de la transaction) et la requête part par un **curseur** (protocole étendu :
   une seule instruction possible). Un `SELECT` préalable fixe le snapshot, ce qui rend `SET transaction_read_only = off` impossible.
3. `statement_timeout` 15 s, 500 lignes max (100 pour l'outil MCP).

Écriture (`allowWriteQueries=true`) : **admin uniquement**, une instruction par exécution, session remise à zéro (`DISCARD ALL`), audit par
empreinte (jamais le texte SQL).

## Pool de connexions
Un `pg.Pool` par (hôte, port, compte, base) : `max: 3`, `min: 0`, `idleTimeoutMillis: 30000`. Un sémaphore par (hôte, port, compte) plafonne en
plus le total à **3 connexions ouvertes toutes bases confondues** (le catalogue est par base : les pools inactifs des autres bases sont fermés pour respecter ce budget) : `max_connections` de la cible n'est pas saturé.
Les données par base (extensions, tables, index) sont collectées toutes les 5 min, séquentiellement, sur les 10 plus grosses bases.

## Événements
`postgres-manager.connections-high` / `.connections-recovered` (> 80 % de `max_connections`), `.locks-blocking` / `.locks-cleared` (verrou bloquant
> 10 s), `.cache-low-hit-ratio` / `.cache-recovered` (ratio < 90 % **sur une base active** : au moins 1000 blocs lus depuis le tick précédent),
`.metrics`, `.down`, `.recovered`, `.action` (audit, persisté).

## Outils MCP
| Outil | Type |
|---|---|
| `postgres_manager_get_server_health` | `readOnly` |
| `postgres_manager_get_active_queries_and_locks` | `readOnly` (littéraux SQL masqués) |
| `postgres_manager_inspect_schema` (`database`, `schema?`, `table?`) | `readOnly` |
| `postgres_manager_run_readonly_query` (`database`, `sql`) | `readOnly`, toujours `BEGIN READ ONLY`, 100 lignes |
| `postgres_manager_terminate_session` (`pid`) | **`destructive`** : validation humaine ; processus système, sessions `ologicos*` et sa propre session refusés ; audité |

## Export `pg_dump` (optionnel)
`POST /api/modules/postgres-manager/instances/:id/databases/:db/dump` (admin, audité), corps `{ "format": "plain" | "custom" }` → flux
`.sql.gz` ou `.dump` (10 min / 2 Gio max, `execFile` sans shell, mot de passe par `PGPASSWORD`). Réponse **501 `UNAVAILABLE`** si `pg_dump` n'est pas
installé sur l'hôte du backend ; l'image Docker actuelle (Alpine) ne l'embarque pas : ajouter `postgresql-client` à `docker/Dockerfile.backend`
si l'export est voulu. API seule : pas de bouton dans l'interface.

## Tests
`npm test -w @ologicos/module-postgres-manager` (module, faux connecteur) · `cd core/backend && node --test ../../modules-pro/postgres-manager/test/postgres-manager.test.js src/connectors/pg.test.js`
(chargeur réel, HTTP, MCP) · `npm test -w @ologicos/frontend` (UI, i18n, pas de hex).

## Test d'intégration contre un vrai PostgreSQL (opt-in)

`modules-pro/postgres-manager/test/postgres-real.test.js` valide le SQL de catalogue, la lecture seule imposée par le moteur, les verrous réels,
VACUUM/REINDEX, `sslMode` et la borne de connexions. Ignoré sans `TEST_PG_URI`.

```bash
npm run test:postgres-real                        # conteneurs jetables postgres:13 et postgres:17 (docker ou podman)
PG_VERSIONS="14 16" npm run test:postgres-real
# ou contre un serveur de test que vous désignez vous-même (superutilisateur requis) :
TEST_PG_URI=postgres://postgres:pw@127.0.0.1:5432/postgres TEST_PG_MAJOR=17 node --test modules-pro/postgres-manager/test/postgres-real.test.js
```

Le test ne crée et ne supprime que le rôle et la base `ologicos_test_<aléa>`.

## Sauvegarde (outil MCP `postgres_manager_backup_database`)

Écrit un `pg_dump` (SQL gzip ou format custom) dans un dépôt du gestionnaire de stockage (`storage` ou `backupStorage` de l'instance, dossier `path`/`backupPath`). Même prérequis que l'export HTTP : binaire `pg_dump` sur l'hôte du backend. Droits : ceux du dépôt pour l'appelant (opérateur/IA).

La sauvegarde est **asynchrone** : si elle dépasse ~20 s, l'outil renvoie un `backupId` (statut `running`) à suivre avec `postgres_manager_get_backup_status` (`done`, `failed`, `interrupted` après redémarrage). Une seule sauvegarde active par base ; 2 en parallèle par module ; historique dans la collection `backups` de l'instance.
