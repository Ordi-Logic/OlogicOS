# Module docker-manager — référence détaillée

Déport de `modules/docker-manager/CLAUDE.md` (invariants condensés là-bas ; ce fichier n’est pas chargé automatiquement).


Supervision/administration d'hôtes Docker (1 instance = 1 hôte ; un swarm = plusieurs instances reliées, vue dérivée — voir « Swarm ») via le **connecteur cœur `docker`** (`core/backend/src/connectors/docker.js`, dockerode). Le module n'importe jamais `dockerode`/`ssh2`.

## Connexion (`connectionType`)
- `ssh` : tunnel `docker system dial-stdio` sur un client ssh2 persistant ; **clé/mot de passe uniquement en mémoire** (aucun fichier temporaire, aucun agent SSH) ; épingler `sshHostKeySha256` (bouton « Récupérer l'empreinte » → `POST /host-key`).
- `local-socket` : `socketPath` en liste blanche (`/var/run/docker.sock`, `/run/docker.sock`, `/run/user/<uid>/docker.sock`, + env `DOCKER_SOCKET_ALLOWED`). Monter le socket dans le conteneur OlogicOS = accès root à l'hôte.
- `tcp-proxy` : `docker-socket-proxy` ou démon TLS (`tlsCa`/`tlsCert`/`tlsKey` en mémoire).

## Invariants
- Collecte : tick 5 s, cadence réelle = `pollingIntervalSec`. Injoignable = résultat `down` (alerte `host-offline` après 2 échecs consécutifs), jamais une exception. Alertes **sur transition** uniquement (`alerts.js`) : unhealthy, crash-loop (RestartCount +3 en 10 min ou `restarting` ×3), retours (`container-recovered`, `host-recovered`).
- Santé/RestartCount/stats : `inspect` + `stats` bornés (150 conteneurs, concurrence 6) ; l'échec d'un conteneur n'invalide jamais la collecte.
- Lecture d'inventaire : tout rôle authentifié. **Logs, inspect, flux live : `admin`/`operator`.** `?reveal=true` (valeurs d'env sensibles) : `admin` seulement, audité ; le masquage est fait **côté serveur** (`PASSWORD|PASSWD|SECRET|TOKEN|KEY|CREDENTIAL`, URL à identifiants).
- Mutations : `requireRole('admin','operator')` + `ctx.getInstance`, audit (`actions`, 30 j) + événement `container-action`. Suppression : saisie du nom exact (`confirm`). Prune : `dryRun` par défaut ; exécution = `dryRun:false` + `confirm:true`.
- Logs live : privés par session (`realtime:session` + `emitToUser`), 3 flux/socket max, 60 min max, fermés à la déconnexion ; aucune ligne de log dans les logs serveur.
- Événements nommés `docker-manager.*` ; outils MCP `docker_manager_*` ; `control_container` et `prune` (`confirm: true` obligatoire) sont `destructive` ; `get_*`, `list_containers`, `inspect_container` et `estimate_prune` sont `readOnly`. Le contenu des logs renvoyé en MCP est une donnée non fiable (`untrusted: true`). L'inspect MCP n'expose que les **clés** d'environnement non sensibles.

## Déploiement (conteneur, stack Compose, modèles)
Détails : `docs/docker-deploiement.md`. Moteur natif via le connecteur `docker` (pull, create, start) : **pas de CLI `docker compose`, pas de fichier temporaire**.
- Routes `containers/deploy`, `stacks/validate|deploy|saved`, `images/check` (admin/operator). Déploiement = 202 `{deployId}` + progression privée `docker-manager.deploy-progress` (`emitToUser`, jamais de valeur d'env). 1 déploiement à la fois par instance (409 `deploy_in_progress`), 15 min max.
- Sécurité (`deploy-validate.js`, `compose.js`) : bind mounts refusés sauf racines `deployAllowedBindRoots` ; socket Docker seulement avec `allowDockerSocketMount` ; réseau `host` seulement avec `allowHostNetwork` ; refus de `build`, `privileged`, `devices`, `pid/ipc`, `cap_add` sensibles. Sous-ensemble Compose documenté ; interpolation appliquée aux valeurs, pas au YAML brut.
- Stacks : collection `stacks` ; valeurs `isSecret` chiffrées (AAD `stack:<instanceId>:<stack>:<clé>`), masquées `********` en lecture, réutilisées au redéploiement. **Non couvertes par `crypto:rotate`** (les anciennes clés restent déchiffrables par `payload.v`).
- Outils MCP `docker_manager_deploy_container` / `docker_manager_deploy_compose_stack` : `destructive`, synchrones (≤ 5 min), sans secret dans le résultat ni l'audit.

## Modification d'un conteneur
- `GET containers/:id/config` (formulaire, env masqué) et `POST containers/:id/update` (202 + même progression que le déploiement), admin/operator. Logique dans `backend/recreate.js`.
- Recréation : pull → stop → rename de l'ancien → create → start → vérification → suppression de l'ancien. **Tout échec après le stop rétablit l'ancien** ; les volumes ne sont jamais supprimés (volumes anonymes remontés par leur nom). `********` = valeur actuelle de la même variable.
- Conteneur d'une stack enregistrée : `savedStack` renvoyé, l'UI édite la stack (`stacks/deploy`) ; `update` refusé (409 `edit_in_stack`).
- Accès étendu (privileged, montage hors politique, namespaces hôte, caps sensibles…) : **admin seulement** (403 `edit_requires_admin`). Les nouveaux montages et un changement de réseau restent soumis à la politique de déploiement, admin compris.

## Swarm
Détails : `docs/docker-swarm.md`. **Aucune entité « swarm » en base** : le swarm est lu depuis l'API Docker d'une instance **manager** ; le `ClusterID` (`snapshot.swarm.clusterId`) relie les instances d'un même cluster.
- Backend : `swarm.js` (état, init/leave, jetons, nœuds), `swarm-cluster.js` (assistant : init puis join des instances choisies), `swarm-services.js`, `swarm-stacks.js` (Compose → services `<stack>_<service>`, réutilise `compose.js`), `swarm-resources.js` (secrets, configs, overlay), `swarm-routes.js` (`/:instanceId/swarm/...`), `mcp-swarm.js` (`docker_manager_swarm_*`), `swarm-state.js` (résumé pur, utilisé par la collecte et les alertes). Le connecteur cœur expose seulement des méthodes génériques (`swarm*`, `listNodes/Services/Tasks/Secrets/Configs`, `serviceLogs`…) ; la validation métier reste dans le module.
- **Jetons de join** (worker/manager) : lus et transmis serveur→serveur par l'assistant, **jamais** renvoyés (HTTP, MCP), journalisés ni audités. **Valeurs de secrets/configs** : jamais relues ; MCP `swarm_create_secret` utilise `approvalSecrets` (saisie humaine sur la carte d'approbation).
- Lecture d'inventaire (état, nœuds, services, stacks, réseaux) : tout rôle ; détails de service, tâches, logs, secrets/configs et **toutes les mutations** : `admin`/`operator`. Suppressions (service, stack, nœud, secret, config, réseau, leave) : nom exact retapé (`confirm`). Dernier manager : `demote`/`remove`/`leave` refusés (`last_manager`) sauf `force` pour `leave`.
- `swarm_join` (MCP) s'appelle sur l'instance qui rejoint (`instanceIds` pour plusieurs) avec `managerInstanceId` ; le manager est résolu via `ctx.getInstance` du module (`swarm-ctx.js`).
- Alertes sur **transition** (`alerts.js` `swarmTransitions`) : nœud hors ligne, service dégradé (running < desired) et leurs retours ; collecte réalisée seulement depuis un manager.
- Non validé contre un vrai démon Docker (aucun en CI) : tests via faux démon Swarm en mémoire (`core/backend/src/docker-manager-swarm.test.js`).

## Tests
`npm test` → `core/backend/src/docker-manager.test.js` (faux connecteur) et `connectors/docker.test.js` (dont un vrai serveur SSH ssh2 + dockerode). UI : `npm test -w @ologicos/frontend` (`ui/docker-manager.test.tsx`). Non validé contre un vrai démon Docker (aucun disponible en CI).

## Nettoyage et épuration automatique
- Le nettoyage manuel et les autres opérations longues attendent le démon jusqu'à 10 minutes. Un satellite (relais HTTP, 60 s) ou un reverse proxy devant OlogicOS peut couper la requête avant : le nettoyage continue alors sur l'hôte.
- Épuration automatique : `GET`/`PUT /api/modules/docker-manager/:instanceId/autoprune` (`PUT` réservé à `admin`) — `mode` (`off`, `dangling`, `unused`), `intervalHours` (6 à 720), `minAgeDays` (0 à 365, filtre Docker `until`, date de construction). Événements `docker-manager.prune-done` et `docker-manager.prune-failed`.
