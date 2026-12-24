# Recettes de déploiement et moteur

Une **recette** décrit comment installer une application sur une machine **déjà déclarée** : hôte Docker (`federation.docker`), Linux (`federation.ssh`), nouveau LXC (`federation.hostProvision`) ou Windows (`federation.windowsExec`). Un module la déclare dans `deploy` de `module.json` ; le [catalogue d'applications](catalogue-applications.md) y ajoute des recettes intégrées et personnalisées, dans le même format (`definitions.deployRecipe` de `module.schema.json`). Si demandé, l'instance du module lié est créée quand le service répond.

Le moteur est dans le cœur (`core/backend/src/instances/deploy*.js`), seul à résoudre les identifiants des machines. Le catalogue l'appelle par `ctx.deployments` (permission `deployments:manage`).

## Recette (`deploy`)
- `docker` : `image`, `tag` (fixe, ou `{{param.<clé>}}` d'un paramètre `select` pour choisir la version), `ports[{container, key}]` (`key` = paramètre qui porte le port publié), `volumes[{name, path}]`, `env`, `command`, `ready{type: tcp|none, portKey, timeoutSec}`.
- `native` (hôte Linux/SSH uniquement) : `apt.packages` / `dnf.packages` (avec `preInstall[]` optionnel : commandes root avant les paquets, ex. ajout du dépôt officiel — utilisé par MongoDB) **ou** `script.url` (URL https fixe, ex. script officiel Docker), `detect` (commande, ou liste de commandes, dont la présence = déjà installé), `services[]` (`systemctl enable --now`), `setup[]` (commandes exécutées en root après l'installation), `ready`, `instanceMap` (fusionné par-dessus celui de la recette). Dans `setup`, chaque `{{param.*}}`, `{{secret.*}}`, `{{ssh.*}}` est **cité pour le shell** ; les paramètres texte n'acceptent de toute façon que `[A-Za-z0-9_.@:/ -]` (ou le `pattern` du manifeste). Le manifeste est du code de confiance (dépôt) : jamais de commande venant de l'utilisateur.
- `compose` : `yaml`, `env`, `ready`, `requiresDockerSocket`. Le YAML ne lit que des `${NOM}` déclarés dans `env` (dont les valeurs acceptent les gabarits), remplacés **après** analyse : pas d'injection de structure. Validé et interprété par le module qui déclare `federation.composeDeploy` et retourne `composeDeployer` (`docker-manager`, sous-ensemble de `docs/docker-deploiement.md`) ; politique de l'instance Docker appliquée (socket, montages). Sur Linux et LXC : fichier normalisé dans `/opt/ologicos/<stack>/compose.json` (0600), puis `docker compose up -d`.
- `windows` : `installer{url https, sha256, type msi|exe, args[]}`, `detect[]` et `services[]` (services Windows), `openPorts[]` (clés de `params` ouvertes dans le pare-feu), `setup[]` (PowerShell, valeurs citées en littéraux), `ready`, `instanceMap`. Exécuté par le module qui déclare `federation.windowsExec` et retourne `windowsExecutor.run` (`windows`, WinRM ou SSH). Le compte doit être administrateur. MSI : `/qn /norestart` ajouté ; sortie 3010 = succès avec avertissement de redémarrage.
- `url` et `username` : adresse affichée à la fin et identifiant rangé au coffre quand aucune instance n'est créée.
- `{{ssh.host|port|username|password|privateKey|passphrase|authType|hostKeySha256}}` : identifiants de la cible SSH (secrets déchiffrés côté backend, chiffrés à nouveau dans l'instance créée, absents des journaux). Permis seulement pour une cible SSH (sinon `UNSUPPORTED_TARGET`). Sert à `docker-manager` : l'instance pilote l'hôte en Docker-over-SSH avec les identifiants de la machine.
- `postDeploy[]` : étapes exécutées depuis le maître une fois le service joignable, avant la création de l'instance. `{type:'http', method, portKey, path, json, expect[], retries, timeoutSec}` (corps rendu avec les gabarits ; ni corps ni réponse ne sont journalisés, seul le statut l'est) et `{type:'wait', portKey, timeoutSec}`. Ex. `adguard-home` : `POST /control/install/configure` (identifiant `admin` + mot de passe généré) puis attente du port web.
- `draft` + `manual{fr,en}` : l'instance est créée **désactivée et incomplète** (`ctx` de création en mode brouillon) quand un humain doit fournir un secret (jeton d'API, mot de passe d'un assistant de premier démarrage). La consigne `manual` s'affiche à la fin du déploiement.
- `params[]` : champs saisis au déploiement (`string|number|boolean|select`, `default`, `min/max`, `pattern`, `consent` pour un texte à accepter, ex. EULA).
- `generated[]` : secrets aléatoires créés côté backend (`password|token`), jamais renvoyés ni journalisés.
- `instanceMap` : valeurs de la configuration de l'instance. Gabarits : `{{param.<clé>}}`, `{{secret.<clé>}}`, `{{host}}`, `{{name}}` (un gabarit seul garde son type).

Exemples : `adguard-home` (postDeploy), `jellyfin` / `plex` / `qbittorrent` / `home-assistant` (draft), `postgres-manager`, `mongodb-manager`, `mysql-manager` (image `mysql:8.4`, compte `root`), `sqlserver-manager` (EULA à accepter via un paramètre `consent` ; mot de passe généré avec majuscule, minuscule et chiffre).

## Cible « nouveau LXC » (Proxmox VE)
Un module qui déclare `federation.hostProvision` (`{ "kind": "lxc" }`) et retourne `hostProvisioner` (`options`, `create`, `destroy`) depuis `register()` ajoute une cible `lxc` à chacune de ses instances ; le cœur ne connaît aucun hyperviseur (`instances/deploy-lxc.js`). Fournisseur actuel : `proxmox-ve` (`backend/provisioner.js`).

Séquence : vérifications (coffre, mot de passe, quota) → paire ed25519 → LXC non privilégié `nesting=1` démarré → **clé rangée au coffre de l'appelant** (entrée privée) → attente de sshd et épinglage de la clé d'hôte → `curl`, `ca-certificates`, `gnupg` (et Docker par get.docker.com) → installation comme sur un hôte Linux. Méthode par défaut : **native si la recette l'offre**, sinon Docker. Les recettes utilisant `{{ssh.*}}` fonctionnent. Ressources proposées : `deploy.lxc` (`cores`, `memoryMiB`, `diskGiB`), sinon 2 / 2048 / 8.

API (catalogue) : `target.kind: "lxc"` + objet `lxc` (`node`, `ostemplate`, `storage`, `bridge`, `password`, facultatifs `hostname`, `vmid`, `cores`, `memory`, `diskGiB`, `vlan`, `ip`, `gw`) ; valeurs proposées par `GET /api/modules/app-catalog/lxc/:instanceId/options?node=`. Codes propres : `PVE_AUTH`, `PVE_FORBIDDEN`, `PVE_UNREACHABLE`, `VMID_TAKEN`, `LXC_CREATE_FAILED`, `LXC_NO_IP`, `LXC_PREPARE_FAILED`, `VAULT_UNAVAILABLE`. **Nettoyer** détruit le LXC créé (VMID et nom d'hôte vérifiés) et l'entrée du coffre.

Limites : modèles Debian/Ubuntu seulement ; interface web seulement (absente des outils MCP, faute de mot de passe et de propriétaire) ; le LXC doit être joignable en SSH depuis le maître ; Docker dans un LXC non privilégié avec le seul `nesting` peut échouer pour certaines images. Non essayé sur un vrai Proxmox (tests simulés).

## Exécution
| Machine | Méthodes, dans l'ordre par défaut |
| :--- | :--- |
| Hôte Docker | `docker`, `compose` |
| Linux (SSH) | `docker`, `compose`, `native` |
| Nouveau LXC | `native`, `docker`, `compose` |
| Windows | `windows` |

Sans instance à créer (choix de l'utilisateur, recette sans module lié, module absent), les secrets générés vont au coffre de l'appelant ; coffre indisponible = refus avant toute action.

`prerequisites → pull → install → wait → create-instance → done`. Sur un hôte Docker : connecteur `docker` (pull, création, démarrage). Sur Linux (SSH) : script `docker pull/run` transmis sur stdin (aucun secret dans la ligne de commande), `sudo -n` si l'utilisateur n'est pas dans le groupe docker. Conteneur `ologicos-<module>-<nom>` (`unless-stopped`, volumes nommés).

Codes d'échec génériques : `COMPOSE_MISSING`, `COMPOSE_INVALID`, `COMPOSE_UNAVAILABLE`, `MOUNT_FORBIDDEN`, `ADMIN_REQUIRED`, `CHECKSUM_MISMATCH`, `DOWNLOAD_FAILED`, `WINDOWS_AUTH`, `WINDOWS_UNREACHABLE`, `POST_DEPLOY_FAILED`, `INVALID_METHOD`, `UNSUPPORTED_TARGET`, `DEPLOY_UNSUPPORTED`, `INVALID_PARAMS`, `NAME_TAKEN`, `DEPLOY_IN_PROGRESS`, `SSH_AUTH`, `SSH_UNREACHABLE`, `DOCKER_UNREACHABLE`, `DOCKER_MISSING`, `SUDO_REQUIRED`, `ALREADY_DEPLOYED`, `PORT_IN_USE`, `IMAGE_PULL_FAILED`, `INSTALL_FAILED`, `READY_TIMEOUT`, `LICENSE_LIMIT`, `INSTANCE_CREATE_FAILED`. Après un échec, le conteneur reste en place (journal consultable) ; **Nettoyer** le supprime explicitement avec ses volumes, ou toute la stack Compose (jamais automatique).

## Modules médias / domotique
`jellyfin`, `plex`, `qbittorrent`, `home-assistant` : conteneur lancé, instance créée **désactivée** avec l'URL ; le secret (clé d'API, jeton Plex, mot de passe qBittorrent, jeton Home Assistant) se saisit ensuite dans l'instance. Aucun dossier média n'est monté (un chemin d'hôte saisi par l'utilisateur permettrait à un opérateur de monter n'importe quel répertoire de la machine) : à ajouter en recréant le conteneur via docker-manager. Home Assistant tourne sans réseau hôte (découverte d'appareils limitée). AdGuard : le port DNS 53 doit être libre sur l'hôte (sinon choisir un autre port) ; en cas de conflit, le journal indique l'erreur du démon.

## Installation native : points d'attention
- Prérequis vérifiés avant d'agir : Linux, root ou `sudo -n`, `apt-get` ou `dnf`/`yum` selon la recette, `curl` (script), `systemctl` (services), commande `detect` absente, port libre (`ss`). Codes : `SUDO_REQUIRED`, `CURL_MISSING`, `PACKAGE_MANAGER_UNSUPPORTED`, `SYSTEMD_REQUIRED`, `ALREADY_DEPLOYED`, `PORT_IN_USE`.
- Aucune désinstallation automatique ni « Nettoyer » : retirer les paquets reste une action manuelle. Le pare-feu de la machine n'est pas modifié.
- Recettes natives : `docker-manager` (script officiel get.docker.com, groupe `docker` pour l'utilisateur SSH) et `mysql-manager` (MariaDB, écoute 0.0.0.0, utilisateur `ologicos` créé avec un mot de passe généré). MariaDB/Docker natifs n'ont pas été essayés sur un vrai hôte : seuls le script produit et la configuration d'instance sont testés.

## Windows : points d'attention
- `mysql-manager` (MariaDB 11.8 LTS) et `mongodb-manager` (MongoDB 8.0) : MSI officiels, version et SHA-256 figés dans la recette. À mettre à jour ensemble ; un fichier différent est refusé.
- MongoDB : `mongosh` est téléchargé (SHA-256 vérifié) le temps de créer le compte `admin`, avant l'ouverture au réseau. La version choisie pour Docker et Linux ne s'applique pas.
- Une instance Windows limitée par un point de terminaison JEA doit quand même avoir un compte administrateur pour déployer.
- Aucune désinstallation automatique.

## SeaweedFS
`seaweedfs` : recette Docker mono-nœud (`weed server -filer -s3`) ; natif et cluster via l'installeur du module (`docs/seaweedfs.md`).

## Limites actuelles
- Le nettoyage n'est plus proposé après un redémarrage d'OlogicOS : l'historique est conservé, pas la liste de ce qui a été créé.
- L'instance est créée sur le maître (pas de `satelliteId`).
- Rien de ce qui précède n'a été essayé sur un vrai Proxmox ni un vrai Windows : les tests simulent Docker, SSH, HTTP et PowerShell.
