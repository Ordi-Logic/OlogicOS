# Installer OlogicOS

OlogicOS démarre **sans aucune configuration** : au premier accès, un assistant en 7 étapes (navigateur) propose les modules, crée l'administrateur, accepte votre clé de licence (facultative), détecte votre réseau et configure les alertes. Deux méthodes, au choix.

| | Natif (Option A) | Docker (Option B) |
|---|---|---|
| Prérequis | Node.js ≥ 20, MongoDB 6+ | Docker + Compose v2 |
| Données OlogicOS | `./data` (à la racine du dépôt) | volume `ologicos_data` (`/data/ologicos`) |
| Base de données | MongoDB local ou distant | conteneur `mongo:7` inclus |

> **Facultatif :** les stockages SMB du gestionnaire de fichiers utilisent `smbclient` (`apt install smbclient`). L'image Docker l'inclut ; le script d'installation tente de l'installer en mode local.

> **Facultatif :** les commandes IPMI du module Server OOB (iDRAC, iLO…) utilisent `ipmitool` (`apt install ipmitool`). L'image Docker l'inclut ; le script d'installation tente de l'installer en mode local. Une mise à jour d'OlogicOS n'installe pas de paquet système : sur une installation existante, lancez la commande à la main.

> **Facultatif :** les sauvegardes et restaurations du module MongoDB utilisent `mongodump` et `mongorestore` (paquet `mongodb-database-tools`). L'image Docker amd64 les inclut ; le script d'installation tente de les installer en mode local (Debian 12/13 et Ubuntu 22.04/24.04), en ajoutant au besoin le dépôt officiel MongoDB.

> **À sauvegarder :** le dossier de données (`data/` ou le volume `ologicos_data`). Il contient `secrets/keys.json`, la clé maître AES-256-GCM : **sans elle, les mots de passe et jetons enregistrés en base sont irrécupérables.** L'assistant propose aussi de télécharger cette clé (étape 3).

---

## Installation automatique (Linux)

Le script [`scripts/install.sh`](scripts/install.sh) télécharge la dernière release GitHub (somme SHA-256 vérifiée) et l'installe en **Docker**, en **local + systemd** ou en **local + PM2**. En local, il valide Node.js (20.19+ ou 22.12+) et propose d'installer Node.js 22 et MongoDB 8.0 s'ils manquent.

```bash
curl -fsSLO https://raw.githubusercontent.com/Ordi-Logic/OlogicOS/main/scripts/install.sh
sudo bash install.sh                                                  # interactif
sudo bash install.sh --mode systemd --install-node --install-mongo -y # sans question
sudo bash install.sh --mode docker --port 8080
```

Toutes les options : `bash install.sh --help` ; aperçu sans rien modifier : `--dry-run`. Le script ne touche pas à une installation existante : les mises à jour se font ensuite dans *Paramètres système → Mises à jour*.

Les deux installateurs (`install.sh`, `install.ps1`) ne s'arrêtent pas pour ce qui peut être corrigé ensuite (processeur sans AVX, échec d'installation de MongoDB, URI invalide, règle de pare-feu…) : ces points sont rappelés à la fin, sous « À corriger ». Si l'application ne démarre pas, ne répond pas ou si le satellite n'est pas enrôlé, le résumé s'affiche quand même et le code de sortie est 1.

**Satellite (édition Enterprise)** : pour superviser un site distant sans ouvrir de ports, la console maître (*Paramètres système → Satellites*) fournit la commande prête à l'emploi, du type `sudo bash install.sh --mode systemd --role satellite --master-url https://… --enroll-token olenr_… -y`. Le satellite n'installe ni MongoDB ni interface. Détails : [`docs/satellites.md`](docs/satellites.md). Avec `--role secondary`, ce satellite reçoit aussi l'interface et peut devenir **maître secondaire**, prêt à remplacer le maître en cas de panne (MongoDB doit rester joignable) ; un satellite déjà installé se convertit avec `--convert-secondary` (commande fournie par la console) : [`docs/maitre-secondaire.md`](docs/maitre-secondaire.md).

## Installation automatique (Windows)

Le script [`scripts/install.ps1`](scripts/install.ps1) est l'équivalent de `install.sh` : release GitHub vérifiée en SHA-256, puis installation **locale** (tâche planifiée démarrée avec Windows, compte local dédié `ologicos`) ou **Docker Desktop**. Il propose d'installer Node.js 22 (zip officiel vérifié) et MongoDB 8.0 (MSI à signature Authenticode vérifiée).

```powershell
# PowerShell « Administrateur » (Windows 10 / Server 2016 ou plus récent)
Invoke-WebRequest https://raw.githubusercontent.com/Ordi-Logic/OlogicOS/main/scripts/install.ps1 -OutFile install.ps1
powershell -ExecutionPolicy Bypass -File .\install.ps1                                         # interactif
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Mode native -InstallNode -InstallMongo -OpenFirewall -Yes
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Mode docker -Port 8080
```

Options : `Get-Help .\install.ps1 -Detailed` ; aperçu sans rien modifier : `-DryRun`. Satellite : `-Role satellite -MasterUrl https://… -EnrollToken olenr_… -Yes`.

> **Mises à jour sous Windows :** les mises à jour automatiques (*Paramètres système → Mises à jour*) sont prises en charge avec le lanceur `run.cmd` généré par ce script (bascule des dossiers par le chien de garde, serveur arrêté ; détails : `docs/mise-a-jour.md`). Une installation faite avec une version antérieure du script doit être réinstallée (`WINDOWS_RUNNER_OUTDATED`). Les journaux sont dans `<dossier>\logs`. La compilation (`npm ci`) s'exécute avec les droits de l'administrateur qui lance le script.

Les sections suivantes décrivent l'installation manuelle.

---

## Option A — Installation locale native (Linux / Windows / systemd / PM2)

### 1. Préparer
```bash
git clone https://github.com/Ordi-Logic/OlogicOS.git && cd OlogicOS
npm ci
npm run build          # compile l'interface web (une seule fois, et après chaque mise à jour du code)
```
Les modules optionnels ne sont pas dans ce dépôt : l'assistant de premier démarrage (puis l'application **Catalogue**) les télécharge. Pour les développer, voir [docs/organisation-modules.md](docs/organisation-modules.md#développer-sur-les-modules-optionnels).

MongoDB doit tourner (par défaut `mongodb://127.0.0.1:27017`). S'il est absent ou protégé, ce n'est pas bloquant : l'assistant permet de saisir une autre URI.

### 2. Démarrer
```bash
npm start              # production
npm run dev            # développement (rechargement automatique)
```
Ouvrez **http://localhost:3000**. Les clés sont générées dans `./data/secrets/keys.json` (0600 sous Linux/macOS). Un `.env` reste possible (`cp .env.example .env`) et reste **prioritaire** sur tout le reste.

- **Depuis une autre machine** : l'assistant exige un *jeton d'installation*, affiché dans les journaux au démarrage et stocké dans `data/secrets/setup-token`. Depuis `localhost`, il n'est pas demandé.
- **Autre emplacement des données** : `OLOGICOS_DATA_DIR=/chemin/absolu`.
- **Sans assistant (automatisation)** : définir `ADMIN_EMAIL` et `ADMIN_PASSWORD` crée l'administrateur au démarrage.

### 3. Service systemd (Linux)
L'application doit se trouver dans un **sous-dossier d'un dossier appartenant à l'utilisateur du service** (ici `/opt/ologicos/app`). L'updater bascule les versions par `rename` et crée `app.staging`, `app.previous` et `app.updater` à côté de l'application : installée directement dans `/opt/OlogicOS`, la mise à jour échoue avec `NOT_WRITABLE` (`/opt` appartient à root).

`/etc/systemd/system/ologicos.service` :
```ini
[Unit]
Description=OlogicOS
After=network-online.target mongod.service
Wants=network-online.target

[Service]
Type=simple
User=ologicos
WorkingDirectory=/opt/ologicos/app
Environment=NODE_ENV=production
ExecStart=/usr/bin/node --env-file-if-exists=/opt/ologicos/app/.env core/backend/src/server.js
Restart=always
# Requis pour les mises à jour automatiques : le chien de garde de rollback doit survivre au redémarrage du service.
KillMode=process
RestartSec=3

[Install]
WantedBy=multi-user.target
```
```bash
sudo useradd --system --home /opt/ologicos ologicos
sudo mkdir -p /opt/ologicos && sudo mv OlogicOS /opt/ologicos/app   # depuis le dossier qui contient le clone
sudo chown -R ologicos: /opt/ologicos
sudo systemctl enable --now ologicos && journalctl -u ologicos -f
```
`Restart=always` permet aussi les mises à jour automatiques (redémarrage supervisé).

### 4. PM2 (Linux / Windows)
```bash
npm i -g pm2
pm2 start node --name ologicos --interpreter none -- --env-file-if-exists=.env core/backend/src/server.js
pm2 save && pm2 startup      # démarrage automatique
```
Sous Linux, un processus non-root ne peut pas ouvrir les ports < 1024 (FTP 21, web 80/443…). `install.sh` le permet en mode PM2 ; après une installation manuelle ou antérieure, exécutez en root :

```bash
echo 'net.ipv4.ip_unprivileged_port_start=21' > /etc/sysctl.d/50-ologicos-ports.conf && sysctl --system
```

Ce réglage vaut pour tous les utilisateurs de la machine. Redémarrez ensuite l'application (`pm2 restart ologicos`).

`--interpreter none` est nécessaire : `server.js` ne démarre que s'il est le script principal de `node`, ce qui n'est pas le cas dans le conteneur de processus par défaut de PM2.
Windows : préférez le script `install.ps1` ci-dessus, ou exécutez ces commandes dans PowerShell ; `pm2-windows-startup` (ou le Planificateur de tâches) relance PM2 au démarrage. Le fichier `keys.json` s'appuie sur les droits du profil utilisateur (le mode `0600` n'existe pas sous Windows) : lancez le service avec un compte dédié.

---

## Option B — Docker Compose (une commande)

```bash
git clone https://github.com/Ordi-Logic/OlogicOS.git && cd OlogicOS
docker compose up -d
```
Ouvrez **http://\<hôte\>:3000**. Aucun `.env` n'est requis. Le jeton d'installation (accès distant à l'assistant) s'obtient avec :
```bash
docker compose logs ologicos | grep -i jeton
```
Derrière un reverse proxy (Traefik, Nginx, Caddy…), définir `TRUST_PROXY` à l'IP ou au CIDR du proxy (ou `true` pour faire confiance au loopback et aux réseaux privés) : sans cela, tous les clients partagent l'adresse du proxy pour les limites de connexion et le journal d'audit. À laisser vide en accès direct.

Personnalisation (facultative, via `.env` ou l'environnement) : `OLOGICOS_PORT` (port publié), `MONGO_URI` / `MONGO_DB` (base externe ; l'URI d'environnement est prioritaire sur l'assistant).

- **Volumes** : `ologicos_data` (clés, configuration), `ologicos_mongo_data` (base) et `ologicos_builds` (modules installés par le [catalogue](docs/catalogue-modules.md), facultatif). MongoDB n'est jamais publié sur l'hôte.
- **Santé** : `docker compose ps` ; le conteneur expose `/api/health` (200 même en attente de MongoDB, pour éviter une boucle de redémarrage).
- **Découverte réseau** : en réseau bridge, l'assistant voit le réseau du conteneur ; saisissez votre plage (ex. `192.168.1.0/24`) à l'étape 5.
- **Mise à jour** : `git pull && docker compose up -d --build` (les volumes sont conservés), ou webhook Watchtower/Portainer (voir `docs/mise-a-jour.md`).
- **Passage à la 0.23** : les modules optionnels ne sont plus dans l'image. Au premier démarrage, ils sont retéléchargés et recompilés (Internet requis, quelques minutes sans eux) ; instances et données sont conservées. Après un `git pull`, supprimez les dossiers `modules-homelab`, `modules-pro` et `modules-enterprise` restants avant de reconstruire.
- **Sauvegarde de la clé** : `docker run --rm -v ologicos_data:/d -v "$PWD":/b alpine cp /d/secrets/keys.json /b/`

---

### Wake-on-LAN avec Docker
Le réseau ponté par défaut ne laisse pas la diffusion atteindre le réseau local : le bouton **Réveiller** (découverte réseau) et le rallumage du module Onduleur restent sans effet. Sous Linux, passez le service `ologicos` en `network_mode: host` (retirez alors ses `ports`, et adaptez `MONGO_URI`, le nom de service `mongo` n'étant plus résolu), ou placez un satellite sur le réseau visé pour la découverte réseau.

## L'assistant de premier démarrage

1. **Bienvenue** — langue FR/EN, nom de l'organisation, état de MongoDB (URI personnalisable : authentification, port, cluster), profil *Homelab / PME / MSP*.
2. **Administrateur** — compte, jauge de robustesse, téléchargement de la clé de récupération.
3. **Réseau** — scan des plages privées (≤ /22) : Proxmox, OPNsense, Home Assistant, bases de données, Docker, SSH… à ajouter en un clic.
4. **Alertes & IA** *(optionnel)* — Discord ou SMTP ; Ollama détecté automatiquement.
5. **Récapitulatif** — « Accéder à mon bureau » : vous êtes connecté directement.

Une fois terminé, l'assistant est **verrouillé définitivement** (HTTP 403) : il ne peut plus créer de compte ni modifier la configuration. Les réglages se changent ensuite dans *Paramètres système*.

## Dépannage
- **MongoDB injoignable au démarrage** : le serveur reste en « mode installation » et reprend seul dès que la base répond (ou après enregistrement d'une URI dans l'assistant) ; rien à relancer.
- **« Clé maître introuvable alors que la base contient des données »** : restaurez `data/secrets/keys.json` (ou définissez `MASTER_ENCRYPTION_KEY`). OlogicOS refuse volontairement d'en générer une nouvelle.
- **Rotation de clé** : `npm run crypto:rotate` (voir `.env.example`).
- **Mot de passe administrateur perdu** : `npm run user:reset-password -- <courriel>` (Docker et autres voies : `docs/recuperation-mot-de-passe.md`).
