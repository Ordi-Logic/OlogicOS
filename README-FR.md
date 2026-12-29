<div align="center">

# OlogicOS (HomelabOS)

**Un WebOS modulaire et serveur MCP central pour piloter votre homelab depuis une seule interface.**

[🇬🇧 English](README.md) · 🇫🇷 **Français**

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?logo=nodedotjs&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-7-47A248?logo=mongodb&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-server-blueviolet)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![License](https://img.shields.io/badge/License-ISC-blue)

</div>

---

## Présentation

**OlogicOS**, édité par **Ordi-Logic**, est un **WebOS modulaire** pour homelab et petites infrastructures : une interface web façon bureau (fenêtres, widgets, bureaux virtuels, mode kiosque) où chaque équipement ou service — Proxmox, OPNsense, iDRAC, switchs, bases de données, Plex… — est un **module** indépendant, auto-découvert. Ces mêmes modules sont exposés comme outils par un **serveur MCP (Model Context Protocol)** intégré, afin que des assistants IA puissent interroger et piloter votre infrastructure en toute sécurité.

## ☕ Soutien

Si OlogicOS vous fait gagner du temps, vous pouvez aider le projet à vivre en m'offrant un café. Merci ! 🙏

<a href="https://www.buymeacoffee.com/ordilogicW" target="_blank">
  <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 50px !important;width: 217px !important;" >
</a>

---

## Sommaire

1. [Architecture & fonctionnalités](#architecture--fonctionnalités)
2. [Éditions & licences](#éditions--licences)
3. [Modules disponibles](#modules-disponibles)
4. [Installation & configuration](#installation--configuration)
5. [Développement & création de modules](#développement--création-de-modules)
6. [Feuille de route & contribution](#feuille-de-route--contribution)

---

## Architecture & fonctionnalités

### Monorepo (npm workspaces)

| Dossier | Paquet | Rôle |
|---|---|---|
| `core/backend` | `@ologicos/backend` | Node.js (ESM), Fastify 5, driver `mongodb` natif (pas de Mongoose), Socket.io, Event Bus, scheduler, serveur MCP (`ologicos-mcp-server`), connecteurs mutualisés |
| `core/frontend` | `@ologicos/frontend` | React 19, TypeScript strict, Vite, Tailwind CSS 4, Zustand, i18next |
| `core/shared` | `@ologicos/shared` | JSON Schemas (`module.schema.json`) et types TypeScript partagés |
| `modules*/*` | un paquet par module | Modules autonomes, auto-découverts |

**Principe fondamental :** `core/` est un chef d'orchestre agnostique. Aucune logique propre à un équipement ou service dans le cœur : tout vit dans les dossiers de modules (`modules`, `modules-homelab`, `modules-pro`, `modules-enterprise`). Un module n'importe jamais le cœur (et inversement) ; il n'utilise que les services injectés via `ctx` (`connectors`, `db`, `events`, `scheduler`, `crypto`, `logger`…) et, côté UI, le SDK `@ologicos/sdk`. Les modules sont découverts en scannant `modules*/*/module.json` au démarrage (backend) et à la compilation via `import.meta.glob` (frontend). Un manifeste invalide désactive uniquement ce module — jamais le cœur.

### Fonctionnalités principales

- **Multi-instance** — chaque module gère 1 à N instances stockées dans MongoDB (sauf modules `singleton`). Aucune config d'équipement dans `.env`.
- **Sécurité**
  - **JWT** court (15 min) avec jeton de renouvellement rotatif ; limitation des tentatives de connexion.
  - Secrets (champs `secret` / `encrypted`) chiffrés en **AES-256-GCM** avant stockage, masqués `********` dans les réponses API, avec rotation de la clé maître (`npm run crypto:rotate`).
  - **RBAC** : rôles `admin`, `operator`, `viewer` (lecture seule) et `allowedModules` par utilisateur ; gestion des comptes, paramètres système et journal d'audit (`audit_logs`, jamais de secret) pour les administrateurs.
  - CSP stricte, HSTS si `COOKIE_SECURE=true`.
- **Interface bilingue (FR / EN) et multi-thèmes** — namespaces i18next par module, tokens sémantiques `hud-*`, thèmes `ologicos-dark` / `ologicos-light`.
- **Expérience bureau** — 1 à 8 bureaux virtuels par utilisateur, widgets et applications fenêtrées, navigation clavier, mode kiosque / mur d'écrans (`?kiosk=true&cycle=true&interval=20`).
- **Serveur MCP (Model Context Protocol)** — Streamable HTTP sur `POST /mcp`, clés Bearer (une par client, lecture seule par défaut, limitables par module, révocables, hachées SHA-256). Chaque module déclare ses outils `readOnly` ou `destructive` ; les outils qui agissent sont audités (`core.mcp.audit`) et les valeurs des arguments ne sont jamais journalisées.
- **Collecte d'événements** — les modules émettent des événements `<moduleId>.<événement>` sur un bus ; ceux de niveau `warning` ou plus (ou `persist: true`) sont stockés dans `system_events` avec TTL (`EVENTS_TTL_DAYS`) et diffusés en temps réel via Socket.io. Le module *Automation Engine* peut y réagir.
- **Scheduler** — jobs par instance avec décalage aléatoire, limites de concurrence globale et par hôte, circuit breaker et backoff exponentiel ; une cible injoignable est un *résultat* (`ok` / `degraded` / `down`), pas un crash.
- **Connecteurs mutualisés** — `rest`, `ssh`, `telnet`, `snmp` (+ récepteur de traps), `mongo`, `mssql`, `pg`, `mysql`, `ipmi`, `net`, `docker`, `websocket`.
- **Production en origine unique** — le backend sert le frontend compilé, `/api`, `/mcp` et `/socket.io`.

---

## Éditions & licences

OlogicOS existe en trois éditions. L'édition est définie par une clé de licence signée Ed25519 (`OLOGIC-V1.…`) vérifiée **100 % hors ligne** — les droits ne dépendent jamais d'un serveur. À chaque démarrage, l'instance transmet son identifiant, sa version, son matériel de base et sa clé de licence à `licensing.ordilogic.ca` (`OLOGICOS_LICENSING=off` le désactive ; voir `docs/licences.md`). Sans clé, le produit fonctionne en **Community**.

| | **Community** | **OlogicOS Pro** | **OlogicOS Enterprise** |
|---|:---:|:---:|:---:|
| Clé de licence | aucune | clé signée | clé signée |
| Instances actives¹ | jusqu'à **5** | selon la clé (**25** par défaut) | **illimitées** |
| Bureau (HUD), modules, serveur MCP, alertes, scheduler | ✅ | ✅ | ✅ |
| Co-Pilote IA | ✅ | ✅ | ✅ |
| Générateur de rapports (`report-builder`) | — | ✅² | ✅ |
| Politiques d'escalade d'incidents (`incident-escalation`) | — | ✅² | ✅ |
| Mises à jour automatiques (`auto-updater`) | — | ✅² | ✅ |
| Intégrations de stockage distant — S3, Google Drive, SFTP (`integrations-pro`) | — | ✅² | ✅ |
| Satellites (`satellites`) | — | — | ✅ |
| Cluster multi-nœuds (`cluster`) | — | — | ✅ |
| Fournisseurs d'identité externes — LDAP/AD, OIDC (`external-auth`) | — | — | ✅ |
| Serveur LDAP (`ldap-server`) | — | — | ✅ |
| Fournisseur SSO — OpenID Connect, forward-auth (`sso-provider`) | — | — | ✅ |
| Validité | — | durée fixe ou perpétuelle | durée fixe ou perpétuelle |
| Période de grâce après expiration | — | 14 jours, droits inchangés | 14 jours, droits inchangés |
| Fenêtre de support & mises à jour | communautaire (GitHub) | jusqu'à la date indiquée dans la clé | jusqu'à la date indiquée dans la clé |

¹ Instances activées, hors modules `singleton` semés par le système et instances du Co-Pilote. À la limite, l'ajout ou la réactivation d'une instance est refusé (`402 LICENSE_INSTANCE_LIMIT_REACHED`) ; les instances existantes ne sont **jamais** désactivées ni supprimées.
² Les fonctionnalités sont listées dans chaque clé : une clé Pro émise peut en inclure n'importe quel sous-ensemble. Les fonctionnalités réservées ne protègent que la *création / modification / nouvelle exécution* (`402 LICENSE_FEATURE_REQUIRED`) ; lecture, suppression, supervision, alertes et escalades déjà configurées continuent de fonctionner.

**Après expiration**, une *période de grâce* de 14 jours conserve tous les droits et affiche un bandeau ambre dans *Paramètres système → Licence & Édition*. Ensuite, les limites Community s'appliquent aux nouveaux ajouts uniquement : supervision, alertes et sauvegardes ne sont jamais interrompues.

- **Activer** : *Paramètres système → Licence & Édition* (admin) — collez la clé ; elle s'applique immédiatement, sans redémarrage.
- **Émettre des clés** (éditeur) : `node scripts-private/generate-license.js --client "Acme" --tier pro --instances 25 --months 12` — voir [docs/licences.md](docs/licences.md).

---

## Modules disponibles

**61 modules**, tous accessibles avec **toutes les licences, Community comprise**, sauf le **Serveur LDAP** (Enterprise). Pour le reste, la licence limite le **nombre d'instances actives** (Community : 5 ; Pro : selon la clé, 25 par défaut ; Enterprise : illimité). Les modules `singleton` (marqués ◆) et le Co-Pilote ne comptent pas dans ce quota.

Seuls les 9 modules système sont livrés avec OlogicOS, dans [`modules/`](modules/) (le dossier `_template` est le gabarit utilisé par `npm run new-module`). Les autres sont optionnels : choisissez-les dans l'assistant de premier démarrage ou dans l'application **Catalogue de modules**. Ils vivent dans les dépôts [homelab](https://github.com/Ordi-Logic/OlogicOS-modules-homelab) (25), [pro](https://github.com/Ordi-Logic/OlogicOS-modules-pro) (23) et [enterprise](https://github.com/Ordi-Logic/OlogicOS-modules-enterprise) (4), extraits ici en sous-modules git pour le développement (voir [docs/organisation-modules.md](docs/organisation-modules.md)).

> La colonne **Collection** indique le dépôt qui contient le module, **pas** la licence requise : un module de la collection `pro` ou `enterprise` s'installe et fonctionne aussi en Community (sauf `ldap-server`).

Quelques **fonctions** à l'intérieur de certains modules sont réservées (✅* dans les tableaux, détail dans la colonne Description) ; voir [Éditions & licences](#éditions--licences).

### Système & plateforme

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **Catalogue de modules ◆** | `module-catalog` | système | ✅ | ✅ | ✅ | Installer, mettre à jour et retirer des modules OlogicOS par lot, avec retour arrière automatique. |
| **Catalogue d'applications ◆** | `app-catalog` | système | ✅ | ✅ | ✅ | Déployez des applications sur vos machines Docker, Linux, Proxmox (LXC) et Windows, et créez vos propres recettes. |
| **Gestionnaire de fichiers** | `file-manager` | système | ✅* | ✅* | ✅ | Parcourir et transférer des fichiers entre stockages : SFTP, S3, GridFS, local, connecteurs du système et machines SSH. *Réservé : les sources SFTP, S3 et Google Drive exigent `integrations-pro`.* |
| **Éditeur de fichiers ◆** | `file-editor` | système | ✅ | ✅ | ✅ | Édite les fichiers texte et de configuration de vos stockages, avec coloration syntaxique. |
| **Centre d'incidents ◆** | `incident-center` | système | ✅* | ✅* | ✅ | Console NOC : alertes dédupliquées, corrélation topologique, maintenances et escalade multi-niveaux. *Réservé : créer ou modifier une politique d'escalade exige `incident-escalation`.* |
| **Santé système** | `system-health` | système | ✅ | ✅ | ✅ | CPU, mémoire et disque de la machine qui héberge OlogicOS. |
| **OlogicOS Co-Pilot** | `ologicos-copilot` | système | ✅ | ✅ | ✅ | Assistant IA et console MCP intégrée : interroge et pilote le homelab en langage naturel via les outils MCP des modules (Ollama, OpenAI-compatible, Anthropic). |

### Infrastructure & virtualisation

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **Proxmox VE** | `proxmox-ve` | homelab | ✅ | ✅ | ✅ | Supervision et administration de serveurs et clusters Proxmox VE via l'API REST. |
| **VMware ESXi** | `vmware-esxi` | pro | ✅ | ✅ | ✅ | Supervision et administration d'hôtes VMware ESXi et de vCenter : VM, stockage, réseau. |
| **Kubernetes** | `kubernetes` | enterprise | ✅ | ✅ | ✅ | Supervision et administration d'un cluster Kubernetes (k3s, RKE2) : nœuds, charges, pods, réseau, stockage, logs, console, YAML et Helm. |
| **Docker Manager (multi-hôtes)** | `docker-manager` | système | ✅ | ✅ | ✅ | Supervision et administration de moteurs Docker locaux ou distants (SSH, socket local, proxy TCP) : conteneurs, stacks Compose, logs, images, volumes et réseaux. |
| **Linux Host Monitor (hôtes distants)** | `linux-host-monitor` | système | ✅ | ✅ | ✅ | Supervision et maintenance sans agent (SSH) de machines Linux : métriques, mises à jour, services systemd, processus et redémarrage. |
| **Windows** | `windows` | pro | ✅ | ✅ | ✅ | Supervision sans agent de serveurs et postes Windows (WinRM HTTPS + JEA ou OpenSSH). |
| **Node.js / PM2** | `nodejs-pm2` | pro | ✅ | ✅ | ✅ | Déployez et administrez des applications Node.js gérées par PM2, sur un hôte Linux ou dans Docker. |
| **Bastion SSH (terminal unifié)** | `ssh-bastion` | pro | ✅ | ✅ | ✅ | Client terminal SSH dans OlogicOS : cibles des autres modules, hôtes autonomes, sessions ad hoc, audit et snippets. |

### Stockage & sauvegardes

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **TrueNAS** | `truenas` | homelab | ✅ | ✅ | ✅ | Supervision et administration de serveurs TrueNAS Scale / Core : pools ZFS, datasets, disques, snapshots, services et alertes. |
| **Ceph** | `ceph` | enterprise | ✅ | ✅ | ✅ | Supervision et administration d'un cluster Ceph via l'API REST du Manager : santé, OSD, pools, RBD, CephFS, RGW, orchestrateur. |
| **SeaweedFS** | `seaweedfs` | homelab | ✅ | ✅ | ✅ | Stockage objet distribué : supervision, identités S3, buckets, volumes et installation Docker ou native. |
| **Sauvegardes & Intégrité** | `backup-monitor` | pro | ✅ | ✅ | ✅ | Supervision des sauvegardes (PBS, Proxmox VE, TrueNAS, ingestion webhook) : santé, fraîcheur RPO, déduplication et vérification d'intégrité. |

### Serveurs de fichiers & Web

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **Serveur web** | `web-server` | homelab | ✅ | ✅ | ✅ | Publie en HTTP/HTTPS les fichiers d'une source du gestionnaire de fichiers : FQDN, ports, certificats, authentification et statistiques. |
| **Traefik** | `traefik` | pro | ✅ | ✅ | ✅ | Installer ou rattacher le reverse proxy Traefik, et publier automatiquement les services OlogicOS. |
| **Serveur de fichiers SMB** | `smb-server` | pro | ✅ | ✅ | ✅ | Partage de fichiers Windows (SMB 2/3) dont chaque dossier provient d'une source du gestionnaire de fichiers, avec ses propres droits. Public ou protégé par comptes. |
| **Serveur de fichiers NFS** | `nfs-server` | pro | ✅ | ✅ | ✅ | Export NFSv3 (sans démon externe) dont chaque dossier provient d'une source du gestionnaire de fichiers. Autorisation par adresse IP et correspondance uid/gid vers des comptes OlogicOS. Délégable à un satellite, avec ou sans réplication. |
| **Serveur FTP / FTPS** | `ftp-server` | homelab | ✅ | ✅ | ✅ | Serveur FTP (mode passif) avec FTPS explicite : une racine et des sous-dossiers montés depuis les sources du gestionnaire de fichiers, chacun avec ses droits. Public ou protégé par comptes. |
| **Serveur SFTP** | `sftp-server` | pro | ✅ | ✅ | ✅ | Serveur SFTP (SSH File Transfer Protocol) : une racine et des sous-dossiers montés depuis les sources du gestionnaire de fichiers, avec mot de passe ou clé SSH. |
| **Serveur TFTP** | `tftp-server` | pro | ✅ | ✅ | ✅ | Serveur TFTP (UDP) exposant une seule source du gestionnaire de fichiers, pensé pour le boot réseau PXE/iPXE : modèles prêts à déployer (netboot.xyz, iPXE, pxelinux, GRUB, WinPE) et aide à la configuration du DHCP. |

### Réseau & sécurité

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **OPNsense** | `opnsense` | homelab | ✅ | ✅ | ✅ | Supervision et configuration de pare-feux OPNsense via l'API REST. |
| **Équipements réseau (switches & routeurs)** | `network-devices` | pro | ✅ | ✅ | ✅ | Supervision et administration de switches L2/L3 et routeurs (Cisco IOS, Cisco Small Business, TP-Link Omada, SNMP générique) pilotées par profils matériels. |
| **Cisco Mobility Express (WLC & flotte AP)** | `cisco-mobility-express` | pro | ✅ | ✅ | ✅ | Supervision et administration d'un contrôleur Wi-Fi Cisco Mobility Express (AireOS), de ses points d'accès, SSID et clients Wi-Fi. |
| **NetBird** | `netbird` | homelab | ✅ | ✅ | ✅ | VPN maillé WireGuard : déploiement, configuration, surveillance et satellites. |
| **AdGuard Home** | `adguard-home` | homelab | ✅ | ✅ | ✅ | Supervision et administration d'instances AdGuard Home : DNS, journal des requêtes, réécritures locales, listes de filtrage. |
| **Cloudflare** | `cloudflare` | homelab | ✅ | ✅ | ✅ | Gestion des zones et enregistrements DNS Cloudflare, DNS dynamique (DDNS), cache, sécurité de zone, tunnels et journal d'audit via l'API Cloudflare. |
| **Domaines & DNS** | `domain-dns` | homelab | ✅ | ✅ | ✅ | DNS, DNS dynamique et suivi d'expiration des domaines : Route 53, Azure, Google, GoDaddy, easyDNS, DNS Made Easy, Cloudflare, DynDNS et DuckDNS. |
| **Certificats** | `certificates` | homelab | ✅ | ✅ | ✅ | Certificats TLS Let's Encrypt, autorité interne et auto-signés, rangés dans le coffre-fort et renouvelés automatiquement. |
| **Surveillance réseau** | `ping-monitor` | homelab | ✅ | ✅ | ✅ | Disponibilité et latence de cibles HTTP(S), TCP et ICMP. |
| **Découverte réseau & scanner de ports** | `network-scanner` | homelab | ✅ | ✅ | ✅ | Inventaire des hôtes, scan de ports, identification de services et détection de dérive par segment réseau. |
| **Cartographie réseau ◆** | `network-topology` | pro | ✅ | ✅ | ✅ | Carte topologique interactive (L2/L3 et virtualisation) corrélée automatiquement depuis les autres modules. |
| **Bouclier ◆** | `security-shield` | pro | ✅ | ✅ | ✅ | Chemins d'attaque, risques et corrections approuvées. |
| **Serveur Syslog** | `syslog-server` | homelab | ✅ | ✅ | ✅ | Reçoit et conserve les journaux des appareils (OPNsense, commutateurs, NAS…). |
| **Serveur LDAP** | `ldap-server` | enterprise | — | — | ✅ | Annuaire LDAP en lecture seule : vos comptes et groupes OlogicOS pour vous connecter à d'autres systèmes (applications, équipements réseau, Linux). *Réservé : le serveur entier exige `ldap-server` (Enterprise).* |

### Matériel & impression

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **iDRAC / IPMI (gestion hors bande)** | `server-oob` | pro | ✅ | ✅ | ✅ | Supervision matérielle, thermique et alimentation de serveurs physiques via leur BMC (Redfish et IPMI over LAN). |
| **Onduleur** | `ups` | pro | ✅ | ✅ | ✅ | Surveillance d'onduleur (NUT, SNMP), arrêt ordonné des machines et rallumage. |
| **Imprimantes réseau** | `printers` | homelab | ✅ | ✅ | ✅ | Supervision et impression sur imprimantes réseau (SNMP Printer-MIB, IPP/IPPS, JetDirect) : consommables, bacs, compteurs, alertes et impression de rapports PDF. |

### Bases de données

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **MongoDB Manager** | `mongodb-manager` | pro | ✅ | ✅ | ✅ | Supervision, exploration des données, gestion des index et diagnostic de performance d'instances MongoDB (standalone ou replica set). |
| **SQL Server Manager** | `sqlserver-manager` | pro | ✅ | ✅ | ✅ | Supervision, performance (DMV), sauvegardes, index, activité et SQL Server Agent d'instances Microsoft SQL Server. |
| **MySQL / MariaDB Manager** | `mysql-manager` | pro | ✅ | ✅ | ✅ | Supervision, verrous InnoDB, requêtes lentes, processus, maintenance des tables et exploration SQL sécurisée de serveurs MySQL 8/9 et MariaDB 10.5 à 11. |
| **PostgreSQL Manager** | `postgres-manager` | pro | ✅ | ✅ | ✅ | Supervision, verrous, requêtes lentes, sessions, maintenance et exploration SQL sécurisée de serveurs PostgreSQL 13 à 17+. |
| **Oracle Manager** | `oracle-manager` | enterprise | ✅ | ✅ | ✅ | Supervision (sessions, tablespaces, blocages, SQL coûteux), console SQL et source de données pour les bases Oracle Database. |

### Applications, médias, domotique & télécom

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **WordPress** | `wordpress` | homelab | ✅ | ✅ | ✅ | Gérez et surveillez des sites WordPress via leur API REST native : articles, brouillons, commentaires, extensions, santé et latence. |
| **Plex Media Server** | `plex` | homelab | ✅ | ✅ | ✅ | Supervision des lectures en direct, du transcodage, des bibliothèques et de la maintenance de serveurs Plex Media Server. |
| **Jellyfin** | `jellyfin` | homelab | ✅ | ✅ | ✅ | Supervision des lectures en direct, du transcodage, des bibliothèques et des tâches planifiées de serveurs Jellyfin. |
| **Immich** | `immich` | homelab | ✅ | ✅ | ✅ | Photothèque Immich : supervision, albums, utilisateurs, bibliothèques externes et files de traitement. |
| **qBittorrent** | `qbittorrent` | homelab | ✅ | ✅ | ✅ | Supervision et pilotage de clients qBittorrent (WebUI API v2) : débits, torrents, mode vitesse alternative, ajout et contrôle. |
| **Home Assistant** | `home-assistant` | homelab | ✅ | ✅ | ✅ | Domotique, énergie et environnement en temps réel : capteurs, prises connectées, thermostats, ouvrants, caméras, scènes et scripts d'instances Home Assistant via WebSocket persistant (sans polling). |
| **VoIP.ms** | `voip-ms` | homelab | ✅ | ✅ | ✅ | Téléphonie IP et passerelle SMS : solde, sous-comptes SIP, numéros DID, appels, messagerie vocale. |
| **Téléphones** | `mobile-devices` | homelab | ✅* | ✅ | ✅ | Téléphones Android appairés : présence, batterie, stockage, position et réseau. *Les téléphones ne comptent pas dans le quota général d'instances : 3 en Community, illimité en Pro et Enterprise.* |

### Automatisation, analyse & outils

| Module | Id | Collection | Community | Pro | Enterprise | Description |
|---|---|---|:---:|:---:|:---:|---|
| **Moteur d'automatisation ◆** | `automation-engine` | pro | ✅ | ✅ | ✅ | Règles « si événement alors actions » entre tous les modules : outils MCP, notifications, webhooks, planification. |
| **Mises à jour encadrées ◆** | `safe-updates` | homelab | ✅ | ✅ | ✅ | Mises à jour Linux avec instantané Proxmox, vérification de santé et retour arrière. |
| **Studio de graphiques** | `custom-charts` | pro | ✅ | ✅ | ✅ | Graphiques composites multi-modules : superposez des métriques de n'importe quel module/instance sur une grille temporelle commune, avec double axe Y, seuils et modèles. |
| **Report Studio ◆** | `report-builder` | pro | ✅* | ✅* | ✅ | Rapports multi-modules archivés, imprimables et exportables (PDF, HTML, Markdown). *Réservé : créer des modèles et générer des rapports exige `report-builder`.* |
| **Boîte à Outils TI ◆** | `it-tools` | homelab | ✅ | ✅ | ✅ | Utilitaires réseau, sécurité et développement, sans aucun service tiers. |

✅* : module accessible avec des limites : certaines fonctions dépendent de la clé (en Pro, seules celles listées dans la clé sont débloquées), ou un quota propre au module s'applique. — : exige une édition supérieure.

---

## Installation & configuration

### Prérequis

- **Node.js ≥ 20** et npm (workspaces)
- **MongoDB** accessible depuis le backend (la configuration Docker embarque MongoDB 7)
- Optionnels selon les modules : `ipmitool` (IPMI), `nmap` (moteur du Network Scanner), accès au socket Docker (Docker Manager, mode socket local)

### Docker (recommandé)

```bash
cp .env.example .env        # puis remplacer TOUS les « change-me »
docker compose up -d
```

L'interface est servie par le backend sur `http://<hôte>:3000` (ou `$PORT`). MongoDB n'est pas publié : seul le service `app` y accède.

### Local

```bash
cp .env.example .env && npm install
npm run dev                                   # backend + Vite (MongoDB requis)

# ou, façon production :
npm run build && npm start                    # redémarrer le backend après chaque build
```

Générez les secrets avec `openssl rand -hex 32` (`JWT_SECRET`, `MASTER_ENCRYPTION_KEY`). Le cœur refuse de démarrer avec des valeurs faibles. Derrière un reverse proxy HTTPS, activez `COOKIE_SECURE=true` et transmettez `Upgrade` sur `/socket.io`. Voir [docs/exploitation.md](docs/exploitation.md) pour l'exploitation (sauvegarde, rotation de clé, clés MCP, dépannage).

### Variables d'environnement

Valeurs par défaut issues de [`.env.example`](.env.example) et de `core/backend/src/config/env.js`. Ne versionnez jamais votre `.env`.

| Variable | Défaut | Description |
|---|---|---|
| `MONGO_URI` | `mongodb://localhost:27017` | URI de connexion MongoDB (surchargée en Docker Compose) |
| `MONGO_DB` | `HomelabOS` | Nom de la base |
| `APP_NAME` | `OlogicOS` | Nom du produit |
| `HOST` | `0.0.0.0` | Adresse d'écoute |
| `PORT` | `3000` | Port HTTP (UI, `/api`, `/mcp`, `/socket.io`) |
| `LOG_LEVEL` | `info` | Niveau de journalisation |
| `JWT_SECRET` | `change-me` | **Requis.** Secret de signature JWT (`openssl rand -hex 32`) |
| `MASTER_ENCRYPTION_KEY` | `change-me-64-hex-chars` | **Requis.** Clé maître AES-256-GCM, 64 car. hex (`openssl rand -hex 32`). À sauvegarder séparément de la base |
| `MASTER_ENCRYPTION_KEY_ID` | `k1` | Identifiant de la clé maître (rotation) |
| `OLD_ENCRYPTION_KEYS` | — | Anciennes clés encore lisibles, `k0:<hex>,k-1:<hex>` |
| `MCP_API_KEY` | `change-me` | Clé MCP racine (≥ 24 car., sinon ignorée). Préférez des clés dédiées via l'application *Clés MCP* |
| `ADMIN_EMAIL` | `admin@example.com` | Premier administrateur (amorçage) |
| `ADMIN_PASSWORD` | `change-me` | Mot de passe du premier administrateur (≥ 8 car., premier démarrage seulement) |
| `ACCESS_TOKEN_TTL` | `15m` | Durée de vie du jeton d'accès |
| `REFRESH_TOKEN_TTL_DAYS` | `7` | Durée du jeton de renouvellement rotatif (jours) |
| `COOKIE_SECURE` | `false` | `true` derrière HTTPS (active aussi HSTS) |
| `LOGIN_RATE_LIMIT` | `10` | Tentatives de connexion / minute / IP |
| `CORS_ORIGINS` | — | Origines CORS autorisées (séparées par des virgules) |
| `SNMP_TRAP_PORT` | `0` | Port du récepteur de traps SNMP (`0` = désactivé ; ex. `1162`) |
| `SNMP_TRAP_COMMUNITIES` | — | Communautés de traps acceptées |
| `ALLOW_PUBLIC_SCAN` | `false` | Autorise le scan de plages publiques (défaut : RFC 1918 / CGNAT uniquement) |
| `NMAP_BIN` | `nmap` from PATH | Binaire nmap optionnel (network-scanner) |
| `IPMITOOL_BIN` | `ipmitool` | Binaire ipmitool (server-oob, connecteur IPMI) |
| `DOCKER_SOCKET_ALLOWED` | — | Liste blanche des chemins de socket Docker (docker-manager, mode socket local) |
| `SCHEDULER_ENABLED` | `true` | Active l'ordonnanceur de jobs |
| `JOB_TIMEOUT_MS` | `60000` | Timeout d'un job |
| `MAX_CONCURRENT_JOBS` | `6` | Collectes simultanées (global) |
| `MAX_JOBS_PER_HOST` | `1` | Collectes simultanées par hôte cible |
| `JITTER_MAX_MS` | `60000` | Plafond du décalage aléatoire initial |
| `BREAKER_FAILURES` | `3` | Échecs consécutifs avant ouverture du circuit breaker (instance `down`) |
| `BREAKER_BACKOFF_MS` | `120000,300000` | Paliers de nouvelle tentative circuit ouvert (le dernier se répète) |
| `REST_DEFAULT_TIMEOUT_MS` | `15000` | Timeout REST par défaut |
| `SSH_IDLE_MS` | `300000` | Fermeture d'une connexion SSH poolée après inactivité |
| `METRICS_TTL_DAYS` | `7` | TTL par défaut des collections déclarées par les modules |
| `EVENTS_TTL_DAYS` | `30` | Conservation des événements persistés |
| `MCP_RATE_LIMIT` | `120` | Requêtes MCP / minute / IP |
| `MCP_TOOL_TIMEOUT_MS` | `30000` | Timeout d'un outil MCP |
| `MCP_ALLOWED_ORIGINS` | — | Origines navigateur autorisées pour `/mcp` (les clients MCP natifs n'en envoient pas) |
| `BACKEND_URL` | `http://127.0.0.1:3000` | Cible du proxy Vite (dev) pour `/api` et `/socket.io` |
| `FRONTEND_DIR` | `core/frontend/dist` | Frontend compilé servi par le backend (vide = API seule) |
| `MODULES_DIR` | _(tous les `modules*`)_ | Racine unique de modules (backend), remplace la liste par défaut |
| `MODULES_DIRS` | _(tous les `modules*`)_ | Racines de modules (backend), séparées par `:` (`;` sous Windows) |
| `OLOGICOS_MODULES_DIR` | `./modules` | Dossier de modules scanné à la compilation par le frontend |

> Plusieurs réglages (rétention, scheduler, sessions, politique de mot de passe…) sont aussi modifiables à chaud dans l'application admin *Paramètres système* et surchargent alors les valeurs d'environnement.

### Tests

```bash
npm test                                      # backend (node --test)
npm test -w @ologicos/frontend                # frontend (Vitest)
npm run test:e2e -w @ologicos/frontend        # E2E (Playwright)
```

---

## Développement & création de modules

```text
modules/<module-id>/
├── module.json          # manifeste validé contre core/shared/schemas/module.schema.json
├── backend/
│   ├── index.js         # exporte register(ctx) -> routes, jobs, handlers MCP
│   ├── routes.js        # routes Fastify montées sous /api/modules/<module-id>
│   ├── jobs.js          # jobs du scheduler, exécutés par instance
│   └── mcp.js           # implémentation des outils/ressources MCP
├── ui/
│   ├── Widget.tsx       # vue compacte du bureau
│   ├── Workspace.tsx    # application complète en fenêtre
│   └── Settings.tsx     # UI de config (optionnelle)
└── locales/
    ├── fr.json          # namespace mod:<module-id>
    └── en.json
```

```bash
npm run new-module mon-switch -- "Mon switch"   # génère le squelette depuis modules/_template
npm install                                     # rattache le nouveau workspace
```

Règles d'or (détails dans [CLAUDE.md](CLAUDE.md) et [docs/creer-un-module.md](docs/creer-un-module.md)) :

- Aucun driver brut dans un module (`ssh2`, `mongodb`, `mssql`…) : utiliser `ctx.connectors`, `ctx.db`, `ctx.events`, `ctx.crypto`.
- Outils MCP nommés `<id_avec_underscores>_<action>` et marqués `readOnly: true` ou `destructive: true`.
- Routes de mutation : `requireRole('admin', 'operator')` et vérification d'instance via `ctx.getInstance(id)`.
- Aucun texte en dur (i18n FR + EN) ni couleur hexadécimale en dur (tokens `hud-*`).
- Ne jamais journaliser ni renvoyer de secret.

Un module est « terminé » quand les tests passent, l'i18n FR+EN est complète, le manifeste est valide et les outils MCP sont documentés.

---

## Feuille de route & contribution

### Feuille de route

D'après le `TODO.md` du projet et l'orientation actuelle (sans engagement de dates) :

- Planification d'événements et rapports (ex. génération périodique d'un rapport).
- Menu de paramètres plus avancé avec gestion des utilisateurs étendue (l'administration des comptes et le RBAC existent déjà ; il s'agit d'aller plus loin).
- Module bloc-notes.
- Nouveaux connecteurs : stockage de rapports, courriel, Slack, notifications.
- Nouveaux modules médias et stockage.

### Contribution

1. Ouvrez une issue pour discuter des changements importants.
2. Respectez les invariants de [CLAUDE.md](CLAUDE.md) (isolation cœur/modules, moindre privilège, i18n FR/EN, tokens `hud-*`).
3. Ajoutez ou mettez à jour les tests ; `npm test` doit rester vert.
4. Documentez les nouveaux outils MCP (`readOnly` / `destructive`) et gardez les deux fichiers de locales complets.

---

## Licence

Le code source est publié sous licence ISC — voir [LICENSE](LICENSE) — © Ordi-Logic. Les éditions Pro / Enterprise sont des droits d'usage commerciaux (clés signées, support et fenêtre de mises à jour) décrits dans [Éditions & licences](#éditions--licences) ; le nom et le logo OlogicOS restent la propriété d'Ordi-Logic.

<div align="center">

<a href="https://www.buymeacoffee.com/ordilogicW" target="_blank">
  <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 50px !important;width: 217px !important;" >
</a>

</div>
