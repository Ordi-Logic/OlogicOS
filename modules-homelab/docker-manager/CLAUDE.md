# docker-manager

1 instance = 1 hôte Docker (un swarm = instances reliées par `ClusterID`, vue dérivée, aucune entité en base). Via le connecteur cœur `docker` (jamais `dockerode`/`ssh2`). Détails : `docs/modules/docker-manager.md`, `docs/docker-deploiement.md`, `docs/docker-swarm.md`.

- **Connexion** : `ssh` (clé/mot de passe en mémoire seulement, pas de fichier temporaire, empreinte `sshHostKeySha256` épinglée) · `local-socket` (`socketPath` en liste blanche ; socket monté = root hôte) · `tcp-proxy` (TLS en mémoire).
- **Collecte** : hôte injoignable ⇒ résultat `down`, jamais d'exception ; échec d'un conteneur n'invalide pas la collecte. Alertes sur transition uniquement (`alerts.js`).
- **RBAC** : inventaire tout rôle ; logs, inspect, flux live, mutations `admin`/`operator`. `?reveal=true` : admin, audité ; masquage des variables sensibles côté serveur. Suppression : nom exact (`confirm`) ; prune : `dryRun` par défaut.
- **Logs live** : privés par session (`realtime:session`), 3 flux/socket, 60 min, jamais dans les logs serveur. En MCP : `untrusted: true`, seules les clés d'env non sensibles.
- **MCP** `docker_manager_*` : `control_container`, `prune` (`confirm: true`), `deploy_*` destructive ; `get_*`, `list_containers`, `inspect_container`, `estimate_prune` readOnly.
- **Déploiement** : moteur natif (pas de CLI `docker compose`, pas de fichier temporaire) ; 202 + progression privée `deploy-progress` (jamais de valeur d'env) ; 1 déploiement/instance (409). Politique (`deploy-validate.js`) : bind mounts hors `deployAllowedBindRoots`, socket Docker, réseau `host`, `build`/`privileged`/`devices`/`pid`/`ipc`/`cap_add` sensibles refusés sauf option explicite. Stacks : valeurs `isSecret` chiffrées (AAD `stack:<instanceId>:<stack>:<clé>`), masquées, NON couvertes par `crypto:rotate`.
- **Modification** (`recreate.js`) : pull → stop → rename → create → start → vérif → suppression ; tout échec après stop rétablit l'ancien ; volumes jamais supprimés. Conteneur de stack : `update` refusé (409 `edit_in_stack`). Accès étendu : admin seulement (403 `edit_requires_admin`).
- **Swarm** : lu depuis un manager. Jetons de join et valeurs de secrets/configs : jamais renvoyés, journalisés ni audités ; `swarm_create_secret` via `approvalSecrets`. Dernier manager : `demote`/`remove`/`leave` refusés (`last_manager`). Suppressions : nom exact retapé.
- **Tests** : `core/backend/src/docker-manager{,-swarm}.test.js` (faux démon), `connectors/docker.test.js`, `modules-homelab/docker-manager/ui/docker-manager.test.tsx`. Aucun vrai démon Docker en CI.
