# Docker Swarm (module `docker-manager`)

Le module `docker-manager` pilote Docker Swarm sans nouvelle entité : **1 instance = 1 hôte Docker**, et un swarm est la réunion de plusieurs instances reliées. L'état est lu depuis l'API Docker d'une instance **manager** (onglet **Swarm**).

## Former un swarm
1. Ouvrez l'onglet **Swarm** d'une instance qui sera manager → **Former un swarm…**.
2. Cochez les instances à faire rejoindre et choisissez leur rôle (worker ou manager). Facultatif : adresse annoncée du manager, autolock.
3. L'assistant initialise le swarm si besoin, puis fait rejoindre chaque instance. Le résultat est donné **par instance** (`joined`, `already_member`, `other_swarm`, `failed` + code). Relancer l'assistant est sans danger : les membres existants sont ignorés.

Les jetons de join sont lus et transmis **côté serveur** : ils ne sont jamais affichés, journalisés ni audités.

Ports à ouvrir entre les hôtes : **2377/tcp** (gestion), **7946/tcp+udp** (découverte), **4789/udp** (overlay). L'adresse annoncée est, par défaut, l'hôte configuré de l'instance ; la renseigner si l'hôte a plusieurs interfaces.

## Gestion (instance manager)
| Sous-onglet | Actions |
| :--- | :--- |
| Aperçu | état, init, assistant, rotation des jetons, autolock, quitter le swarm |
| Nœuds | drain/activer, promouvoir/rétrograder, retirer (nom d'hôte retapé) |
| Services | créer, ajuster les réplicas, mettre à jour l'image, redémarrer, retour arrière, supprimer, tâches et logs |
| Stacks | déployer un fichier Compose (`deploy.replicas|mode|placement.constraints` pris en charge), supprimer |
| Secrets, configs & réseaux | créer/supprimer ; valeurs jamais relues ; réseaux overlay |

Les stacks utilisent le même sous-ensemble Compose que le déploiement local (`docs/docker-deploiement.md`) : pas de `build`, `privileged`, `devices`, `network_mode`, `cap_add`. Les services de la stack absents du fichier sont **conservés** et signalés.

## Sécurité
- Lecture d'inventaire : tout rôle. Détails, logs, secrets/configs et mutations : `admin`/`operator`.
- Suppressions et `leave` : le nom exact doit être retapé. Le **dernier manager** ne peut être ni rétrogradé, ni retiré, ni quitter sans `force` (quorum Raft).
- Bind mounts soumis à la politique de l'instance (`deployAllowedBindRoots`), comme pour les conteneurs.

## Alertes et événements
`docker-manager.swarm-node-down|recovered` et `swarm-service-degraded|recovered` (une notification par transition). Collecte uniquement depuis un manager (nœuds non prêts, services avec `running < desired`).

## Outils MCP
Lecture seule : `docker_manager_swarm_status`, `_list_nodes`, `_list_services`, `_service_tasks`, `_service_logs` (contenu non fiable). Destructifs : `_init`, `_join` (appel sur l'instance qui rejoint, avec `managerInstanceId`), `_leave`, `_node_update`, `_service_create|scale|update_image|rollback|remove`, `_deploy_stack`, `_create_secret` (valeur saisie sur la carte d'approbation), `_create_network`. Recettes Co-Pilote : `swarm-form`, `swarm-service-troubleshoot`, `swarm-deploy-service`.
