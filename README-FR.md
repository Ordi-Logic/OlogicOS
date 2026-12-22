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

**Principe fondamental :** `core/` est un chef d'orchestre agnostique. Aucune logique propre à un équipement ou service dans le cœur : tout vit dans les dossiers de modules (`modules`, `modules-homelab`, `modules-pro`, `modules-enterprise`). Un module n'importe jamais le cœur (et inversement) ; il n'utilise que les services injectés via `ctx` (`connectors`, `db`, `events`, `scheduler`, `crypto`, `logger`…) et, côté UI, le SDK `@ologicos/sdk`. Les modules sont découverts en scannant `modules/*/module.json` au démarrage (backend) et à la compilation via `import.meta.glob` (frontend). Un manifeste invalide désactive uniquement ce module — jamais le cœur.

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

OlogicOS existe en trois éditions. L'édition est définie par une clé de licence signée Ed25519 (`OLOGIC-V1.…`) vérifiée **100 % hors ligne** — aucun serveur d'activation, aucune télémétrie. Sans clé, le produit fonctionne en **Community**.

| | **Community** | **OlogicOS Pro** | **OlogicOS Enterprise** |
|---|:---:|:---:|:---:|
| Clé de licence | aucune | clé signée | clé signée |
| Instances actives¹ | jusqu'à **5** | selon la clé (**25** par défaut) | **illimitées** |
| Bureau (HUD), modules, serveur MCP, alertes, scheduler | ✅ | ✅ | ✅ |
| Co-Pilote IA (`ai-copilot`) | — | ✅² | ✅ |
| Générateur de rapports (`report-builder`) | — | ✅² | ✅ |
| Politiques d'escalade d'incidents (`incident-escalation`) | — | ✅² | ✅ |
| Mises à jour automatiques (`auto-updater`) | — | ✅² | ✅ |
| Intégrations de stockage distant — S3, Google Drive, SFTP (`integrations-pro`) | — | ✅² | ✅ |
| Validité | — | durée fixe ou perpétuelle | durée fixe ou perpétuelle |
| Période de grâce après expiration | — | 14 jours, droits inchangés | 14 jours, droits inchangés |
| Fenêtre de support & mises à jour | communautaire (GitHub) | jusqu'à la date indiquée dans la clé | jusqu'à la date indiquée dans la clé |

¹ Instances activées, hors modules `singleton` semés par le système. À la limite, l'ajout ou la réactivation d'une instance est refusé (`402 LICENSE_INSTANCE_LIMIT_REACHED`) ; les instances existantes ne sont **jamais** désactivées ni supprimées.
² Les fonctionnalités sont listées dans chaque clé : une clé Pro émise peut en inclure n'importe quel sous-ensemble. Les fonctionnalités réservées ne protègent que la *création / modification / nouvelle exécution* (`402 LICENSE_FEATURE_REQUIRED`) ; lecture, suppression, supervision, alertes et escalades déjà configurées continuent de fonctionner.

**Après expiration**, une *période de grâce* de 14 jours conserve tous les droits et affiche un bandeau ambre dans *Paramètres système → Licence & Édition*. Ensuite, les limites Community s'appliquent aux nouveaux ajouts uniquement : supervision, alertes et sauvegardes ne sont jamais interrompues.

- **Activer** : *Paramètres système → Licence & Édition* (admin) — collez la clé ; elle s'applique immédiatement, sans redémarrage.
- **Émettre des clés** (éditeur) : `node scripts-private/generate-license.js --client "Acme" --tier pro --instances 25 --months 12` — voir [docs/licences.md](docs/licences.md).

---

## Modules disponibles

25 modules sont fournis dans [`modules/`](modules/) (le dossier `_template` est le gabarit utilisé par `npm run new-module`).

### Infrastructure & virtualisation

| Module | Id | Description |
|---|---|---|
| **Proxmox VE** | `proxmox-ve` | Supervision et administration de serveurs/clusters Proxmox VE via l'API REST. |
| **Docker Manager** | `docker-manager` | Moteurs Docker locaux ou distants (SSH, socket local, proxy TCP) : conteneurs, stacks Compose, logs, images, volumes, réseaux. |
| **Linux Host Monitor** | `linux-host-monitor` | Supervision et maintenance sans agent (SSH) de machines Linux : métriques, mises à jour, services systemd, processus, redémarrage. |
| **Windows** | `windows` | Supervision sans agent de Windows Server 2012 R2–2025 et de Windows 10/11 (WinRM HTTPS + JEA, ou OpenSSH) : CPU, RAM, volumes, services, journal d'événements, redémarrage en attente. |
| **SSH Bastion** | `ssh-bastion` | Terminal SSH unifié : cibles issues des autres modules, hôtes autonomes, sessions ad hoc, audit et snippets. |
| **TrueNAS** | `truenas` | TrueNAS Scale / Core : pools ZFS, datasets, disques, snapshots, services et alertes. |
| **Backups & Integrity** | `backup-monitor` | Suivi des sauvegardes (PBS, Proxmox VE, TrueNAS, ingestion par webhook) : santé, fraîcheur RPO, déduplication, vérification d'intégrité. |

### Réseau & sécurité

| Module | Id | Description |
|---|---|---|
| **OPNsense** | `opnsense` | Supervision et configuration de pare-feu OPNsense via l'API REST. |
| **Network Devices** | `network-devices` | Supervision et administration de switchs/routeurs L2/L3 (Cisco IOS, Cisco Small Business, TP-Link Omada, SNMP générique) pilotés par profils matériels. |
| **Cisco Mobility Express** | `cisco-mobility-express` | Contrôleur Wi-Fi Cisco Mobility Express (AireOS) : points d'accès, SSID et clients Wi-Fi. |
| **AdGuard Home** | `adguard-home` | DNS, journal des requêtes, réécritures locales et listes de filtres. |
| **Cloudflare** | `cloudflare` | Zones et enregistrements DNS, DNS dynamique, cache, sécurité de zone, tunnels, journal d'audit. |
| **WordPress** | `wordpress` | Supervision et gestion de sites WordPress via l'API REST : articles et brouillons, modération des commentaires, extensions, santé et latence. |
| **Ping Monitor (Network monitor)** | `ping-monitor` | Disponibilité et latence de cibles HTTP(S), TCP et ICMP. |
| **Network Scanner** | `network-scanner` | Découverte réseau : inventaire d'hôtes, scan de ports, identification de services et détection de dérive par segment. |
| **Network Topology** | `network-topology` | Carte interactive de topologie (L2/L3 et virtualisation) corrélée automatiquement depuis les autres modules (singleton). |

### Matériel (out-of-band)

| Module | Id | Description |
|---|---|---|
| **iDRAC / IPMI (Server OOB)** | `server-oob` | Supervision matérielle, thermique et énergétique de serveurs physiques via leur BMC (Redfish et IPMI over LAN). |

### Bases de données

| Module | Id | Description |
|---|---|---|
| **MongoDB Manager** | `mongodb-manager` | Supervision, exploration des données, index et diagnostics de performance (standalone ou replica set). |
| **SQL Server Manager** | `sqlserver-manager` | Performance (DMV), sauvegardes, index, activité et SQL Server Agent pour Microsoft SQL Server. |
| **MySQL / MariaDB Manager** | `mysql-manager` | Verrous InnoDB, requêtes lentes, processus, maintenance des tables et exploration SQL sécurisée (MySQL 8/9, MariaDB 10.5–11). |
| **PostgreSQL Manager** | `postgres-manager` | Verrous, requêtes lentes, sessions, maintenance et exploration SQL sécurisée (PostgreSQL 13 à 17+). |

### Médias, domotique & télécom

| Module | Id | Description |
|---|---|---|
| **Plex Media Server** | `plex` | Lectures en direct, transcodage, bibliothèques et maintenance de Plex. |
| **Jellyfin** | `jellyfin` | Lectures en direct, transcodage, bibliothèques et tâches planifiées de Jellyfin. |
| **qBittorrent** | `qbittorrent` | Supervision et contrôle de clients qBittorrent (WebUI API v2) : débits, torrents, mode vitesse alternative, ajout de téléchargements. |
| **Home Assistant** | `home-assistant` | Domotique, énergie et environnement en temps réel via WebSocket persistant : capteurs, prises, thermostats, volets, caméras, scènes, scripts. |
| **VoIP.ms** | `voip-ms` | Téléphonie IP et passerelle SMS : solde, sous-comptes SIP, numéros DID, appels, messagerie vocale. |

### Plateforme & IA

| Module | Id | Description |
|---|---|---|
| **Automation Engine** | `automation-engine` | Règles « si événement alors actions » inter-modules : outils MCP, notifications, webhooks, planification (singleton). |
| **OlogicOS Co-Pilot** | `ologicos-copilot` | Assistant IA et console MCP intégrée : interrogez et pilotez le homelab en langage naturel (Ollama, compatible OpenAI, Anthropic). |
| **System Health** | `system-health` | CPU, mémoire et disque de la machine qui héberge OlogicOS. |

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
