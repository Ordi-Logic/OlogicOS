# TODO — OlogicOS

## 🐛 Bogues & Correctifs prioritaires
- [ ] **Mises à jour (Core / Outils)** : Mauvais outil utilisé pour les mises à jour (a utilisé `sécurité` au lieu de `all`).
- [ ] **Studio Graphique** : La sauvegarde n'indique pas avoir réussi et le message de non-sauvegarde reste affiché.
- [ ] **Windows** : Mauvaise détection de KB — exemple : `Mise à jour de la sélection disjointe pour Microsoft Defender Antivirus – 2267602 Ko (version 1.467.28.0)` (`2267602` n'est pas un KB).
- [ ] **Windows** : Améliorer la détection de présence (affiche actuellement *dégradé* quand la machine est éteinte/injoignable, et le Widget conserve les dernières données).
- [X] **Windows** : Script d'installation a des caractère bizarre pour les accents.
  - [X] Signature du MSI MongoDB invalide : installation refusÃ©e.
  - [X] npm warn deprecated jpeg-exif@1.1.4: Package no longer supported. Contact Support at https://www.npmjs.com/support for more info.
- [ ] **Linux** : Le log de mise à jour semble coupé avant la fin.
- [ ] **Docker** : La suppression des images orphelines finit par *Hôte injoignable* si l'opération est trop longue.
- [ ] **Copilot** : Empêcher l'IA d'inventer des `instanceId`.
- [ ] **Core (MAJ Maître)** : Déclencher un refresh automatique de l'interface suite à une mise à jour du maître.
- [ ] **Satellites** : Meilleure gestion/affichage des satellites en erreur.

## 🏗️ Cœur, Infrastructure, Maître & Satellites

### Maître, Licences & Architecture
- [ ] **Haute disponibilité** : Ajouter un maître secondaire pour la redondance.
- [ ] **Performances** : Analyser l'utilisation des modules natifs Node.js (`cluster` / `worker_threads`).
- [ ] **Instances** : Permettre de redémarrer un module / une instance.
- [ ] **Licences** : Déplacer le script de licensing.
- [ ] **Licences** : Étudier un système de licence en ligne avec renouvellement automatique.
- [ ] **Documentation** : Rendre la documentation utilisateur accessible directement dans chaque module.
- [ ] **Mises à jour Windows** : Valider les mises à jour automatiques sur une VM Windows réelle (verrous de dossiers, `tar.exe`, `npm.cmd`, `run.cmd` jamais exécutés).
  - *Limites connues* : Installations avec l'ancien `run.cmd` refusées (`WINDOWS_RUNNER_OUTDATED`) ; PM2 sous Windows non pris en charge.

### Satellites
- [ ] **Hors ligne** : Planification autonome sur le satellite pendant une coupure du lien (aujourd'hui la collecte est pilotée par le maître, donc en pause hors ligne).
- [ ] **Relais réseau** : Supporter le relais des corps de requête non-JSON (les grosses réponses sont déjà tirées par morceaux).
- [ ] **Cycle de vie** : Permettre de désinstaller un satellite à distance.
- [ ] **Déploiement Docker** : Gérer le cas où le volume existe déjà lors du déploiement d'un satellite.
- [ ] **Réseau Docker** : Évaluer si le réseau doit être en mode `bridge` ou non pour les satellites.

---

## 🔐 Sécurité, Utilisateurs & Authentification
- [ ] **Récupération de compte** : Prévoir un système de récupération de mot de passe.
- [ ] **Authentification avancée** : Ajouter l'identification faciale avec NIP (roulette contrôlée à la main).
- [ ] **Authentification par compte Google**
---

## 🤖 Copilot, MCP & Automatisation

### Copilot & MCP
- [ ] **Outils MCP autonomes** : Ajouter des outils non liés à un module (ex. : revenir dans quelques minutes avec un test, outils `http`, `tcp`, `udp`, sauvegarde de rapport).
- [ ] **Mémoire IA** : Lors d'une erreur d'outil causée par l'IA, enregistrer la cause dans une mémoire dédiée pour éviter la récidive.
- [ ] **Permissions MCP** : Permettre de modifier le type d'outil (`read`, `write`, `destructive` — envisager de renommer *destructif* en *modification*).
- [ ] **Vocal** : Intégrer TTS & STT.
- [ ] **Automatisation** : Les fonctions MCP de base de données ne sont pas accessible dans l'automatisation.

### Automatisation
- [ ] **Mode avancé** : Version avancée style Node-RED.

## 🔧 Améliorations des modules existants

### Virtualisation, Conteneurs & OS
- [ ] **Linux host** :
  - Détecter les services gérés par d'autres modules (ex. : Docker).
  - Ajouter le déploiement de certains systèmes (comme dans Docker).
- [ ] **Docker** :
  - Rendre les templates disponibles éditables (ajout de nouveaux modèles).
  - Déploiement sur le système au besoin et vérifier si des sous-services peuvent être déployés.
- [ ] **Proxmox** : Permettre la création et la modification de conteneurs LXC et de VM.
- [ ] **Bastion SSH** : Remplacer par un module **Remote** unifié (RDP, Telnet, SSH, VNC).
- [ ] **Bastion SSH** : Permettre d'ajouter des exemples de commandes

### Réseau, Web & Domotique
- [ ] **Appareils réseau** : Rendre les modèles d'appareils sous forme de templates importables.
- [ ] **OPNsense** : Dans l'onglet *Services & Systèmes*, donner plus de place à la section *Journaux* et moins à *Services & Démons*.
- [ ] **Opnsense** : HAProxy/NGinx auto configuration à partir des modules.
- [ ] **Web Server** :
  - Ajouter ACME / Let's Encrypt, reverse-proxy et HTTP/2.
  - Ajouter un API d'envoi de courriel.
- [ ] **Home Assistant** :
  - Étendre aux autres modules la mise à jour dynamique des Widgets lors d'un changement de configuration.
  - Je ne semble pas voir toutes les mise à jour disponible
- [ ] **Immich** : Déployable
- [ ] **Traefik** : Le fournisseur HTTP (providers.http) pour mettre à jour les routes
- [x] **Traefik** : Catalogue de Plugin
- [ ] **Traefik** : Load balancing multi instance
- [ ] **Node.js** : Possibilité de démarrer un projet vierge directement dans l'application et de monté sont dossier dans le gestionnaire de fichier.

### Données & Visualisation
- [ ] **Base de données (MongoDB, MySQL, SQL Server, MariaDB)** : Enrichir les fonctionnalités disponibles. Création d'application déployable avancé.

### Améliorations diverses
- [ ] **Catégories de module** : Revoir les catégorie de certain module (Linux et Windows sont dans des catégories différente, Santé système est dans supervision...)
- [ ] **Interactions entre modules** : voir [docs/idees-interactions-modules.md](docs/idees-interactions-modules.md).
- [ ] **Windows** : Meilleur support et fonctionnalité.
- [x] **Verrouillage** : Protection et verrouillage du portail, en mode Kioske conserve le dashboard mais demande un login pour revenir en mode dashboard.

## ✨ Nouveaux modules à ajouter
- [ ] **API Builder**
- [ ] **Git**
- [ ] **Google Home & Fire TV** (partage, TTS, contrôle)
- [ ] **S3, DHCP, DNS** (basé sur les dépôts de fichiers configurés, compatible satellite)
- [ ] **Web Editor** : Style pour monté un site avec des blocs. Récupère les balises du Server Web
- [ ] **SFTPGo**
- [ ] **MQTT** : Publish et abonnement
- [ ] **DIDWW**
- [ ] **Kubernetes** K3S ou K8S
- [ ] **Netbird/Tailscale**
- [ ] **Crafty 4**
- [ ] **Remote support** Fork de RustDesk