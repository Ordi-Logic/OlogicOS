# mongodb-manager

Supervision, exploration, index management and diagnostics of external MongoDB instances (standalone / replica set). One instance = one connection URI.

- **Connexion** : `ctx.connectors.mongo` uniquement (pool et fermeture sur inactivité tenus par le connecteur cœur, clé = URI + délai). TLS est ajouté à l'URI (`tls`, `tlsAllowInvalidCertificates`), donc à la clé de pool. Aucune connexion n'est mémorisée dans le module. `bson` (sérialisation EJSON, aucun accès réseau) est la seule dépendance : `npm install` à la racine pour mettre à jour le lockfile.
- **Lecture seule** : `readOnlyMode` (défaut `true`) ; tout sauf `false` explicite est traité comme lecture seule (`assertWritable`, `backend/routes.js`). Mutations : création/suppression d'index, `killOp` (confirmation `confirm == opid`), audités (`mongodb-manager.action`). Aucune route d'écriture de données ni de commande libre.
- **Requêtes** (`backend/validate.js`) : JSON ≤ 64 Kio, profondeur ≤ 20, `$where/$function/$accumulator` refusés, pipeline en liste blanche (ni `$out` ni `$merge`), `$limit` imposé (100 UI, 25 MCP), `maxTimeMS` 10 s. Les bases `admin/local/config` sont réservées aux admins (UI) et interdites au MCP.
- **Événements** : `mongodb-manager.{metrics,down,recovered,member-down,member-recovered,replication-lag,replication-recovered,connections-high,connections-recovered,slow-op,action}` (transitions seulement ; commandes expurgées, aucun secret).
- **Outils MCP** (tous `readOnly`) : `mongodb_manager_get_server_health`, `mongodb_manager_list_databases_and_collections`, `mongodb_manager_analyze_slow_queries`, `mongodb_manager_run_readonly_query`.
- **Tests** : `node --test modules-pro/mongodb-manager/backend` (faux Db, sans MongoDB) ; `npm test -w @ologicos/frontend -- mongodb-manager`.
- **Non validé sur un vrai serveur** : `replSetGetStatus` multi-nœuds et lag réel, `currentOp`/`killOp` sur serveurs managés (permissions), `dbStats` sur très grosses bases, filtre EJSON étendu.

## Sauvegarde (outil MCP `mongodb_manager_backup_database`)

Écrit une archive `mongodump --archive --gzip` (restaurable avec `mongorestore --archive --gzip`) dans un dépôt du gestionnaire de stockage (`storage` ou `backupStorage` de l'instance, dossier `path`/`backupPath`). Prérequis : binaire `mongodump` (MongoDB Database Tools) sur l'hôte du backend, sinon `UNAVAILABLE`. L'URI (mot de passe) passe par un fichier temporaire 0600, jamais en argument. Bases système refusées.

La sauvegarde est **asynchrone** : si elle dépasse ~20 s, l'outil renvoie un `backupId` (statut `running`) à suivre avec `mongodb_manager_get_backup_status` (`done`, `failed`, `interrupted` après redémarrage). Une seule sauvegarde active par base ; 2 en parallèle par module ; historique dans la collection `backups` de l'instance.
