# Déploiement Docker (module `docker-manager`)

Depuis le Workspace : **+ Déployer** → Conteneur ou Stack Compose, puis console de progression. L'onglet Modèles renvoie au [catalogue d'applications](catalogue-applications.md). Depuis le Co-Pilote : outils MCP `docker_manager_deploy_container` et `docker_manager_deploy_compose_stack` (validation humaine obligatoire, `destructive`). Rôles `admin` / `operator` uniquement.

## Moteur
Le module passe par le connecteur cœur `docker` (dockerode : tunnel SSH, socket local, TCP/TLS) : pull avec progression par couche, création, démarrage, puis vérification d'état à 3 s. Les stacks Compose sont interprétées nativement (aucune CLI, aucun fichier temporaire) et étiquetées `com.docker.compose.project|service` + `ologicos.managed=true`, ce qui les rend visibles dans l'onglet Conteneurs. Redéploiement : seuls les services dont la configuration a changé (label `ologicos.config-hash`) sont recréés ; les services retirés du YAML sont supprimés.

## Modifier un conteneur existant
Onglet Conteneurs → **Modifier** (`admin` / `operator`).
- **Conteneur seul** : nom, image, ports, volumes, variables, réseau, politique de redémarrage, limites RAM/CPU. Le conteneur est recréé (courte interruption) ; commande, healthcheck, labels et autres réglages sont repris. Les volumes sont conservés. Si le nouveau conteneur ne démarre pas, l'ancien est rétabli. Un conteneur arrêté reste arrêté.
- **Conteneur d'une stack déployée par OlogicOS** : le Compose et le `.env` enregistrés s'ouvrent ; seuls les services changés sont recréés (sans retour arrière automatique).
- **Conteneur d'un projet Compose externe** : modifiable, mais le prochain `docker compose up` sur l'hôte annulera la modification tant qu'elle n'est pas reportée dans le fichier.
- **Refusés** : conteneur d'OlogicOS lui-même, conteneurs `--rm`, conteneurs dont d'autres partagent le réseau (`network_mode: container:`). Les conteneurs à accès étendu (privileged, montage hôte hors politique…) ne sont modifiables que par un `admin`.

## Sous-ensemble Compose
Pris en charge : `image`, `container_name`, `command`, `entrypoint`, `environment`, `ports`, `volumes`, `networks`, `restart`, `depends_on`, `labels`, `healthcheck`, `mem_limit`, `cpus`, `deploy.resources.limits`, `user`, `working_dir`, `hostname`, `cap_add` (liste restreinte), `cap_drop`, `extra_hosts`, `tty`, `stdin_open`. Variables `${VAR}`, `${VAR:-défaut}`, `${VAR:?erreur}`.
Refusés : `build`, `privileged`, `devices`, `pid`, `ipc`, `env_file`, `secrets`, `configs`, `extends`, `security_opt`, `links`, `network_mode: host` (sauf réglage).

## Réglages d'instance
- `deployAllowedBindRoots` : racines d'hôte autorisées pour les montages (vide = volumes nommés uniquement).
- `allowDockerSocketMount` : requis pour Dozzle, Watchtower, Portainer Agent.
- `allowHostNetwork` : autorise `network_mode: host`.

## Secrets
Les variables `isSecret` (ou clés `PASSWORD|SECRET|TOKEN|KEY|CREDENTIAL`) sont chiffrées en AES-256-GCM en base, jamais renvoyées (`********`) et réutilisées au redéploiement. Limite : `npm run crypto:rotate` ne les rechiffre pas (elles restent lisibles avec les anciennes clés).

## Limites
Non validé contre un vrai démon Docker. Réseaux multiples : tous les points d'accès sont passés à la création (moteur ≥ 1.44).
