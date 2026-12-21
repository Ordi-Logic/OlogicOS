# TODO — OlogicOS

## 🐛 Bogues & Correctifs prioritaires
- [ ] **Mises à jour (Core / Outils)** : Mauvais outil utilisé pour les mises à jour (a utilisé `sécurité` au lieu de `all`).
- [ ] **Studio Graphique** : La sauvegarde n'indique pas avoir réussi et le message de non-sauvegarde reste affiché.
- [ ] **Windows** : Mauvaise détection de KB — exemple : `Mise à jour de la sélection disjointe pour Microsoft Defender Antivirus – 2267602 Ko (version 1.467.28.0)` (`2267602` n'est pas un KB).
- [ ] **Windows** : Améliorer la détection de présence (affiche actuellement *dégradé* quand la machine est éteinte/injoignable, et le Widget conserve les dernières données).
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
- [ ] **Spécialistes** : Ajouter un éditeur de spécialiste (onglet *Spécialiste*).
- [ ] **Vocal** : Intégrer TTS & STT.
- [ ] **Instance disable** : Dans les outils MCP si un instanceId est passé dans instanceIds et qu'il est désactivé simplement pas en tenir compte plutot que de généré un erreur.
- [ ] **Automatisation** : Les fonctions MCP de base de données ne sont pas accessible dans l'automatisation.

### Automatisation
- [ ] **IA & Planification** : Ajouter des outils dans le moteur d'automatisation pour permettre à l'IA de planifier des tâches.
- [ ] **UX de création** : Faciliter la préparation des tâches (formulaire CRON, meilleur accompagnement à l'étape d'action — ex. sélection directe d'un rapport à produire).
- [ ] **Mode avancé** : Version avancée style Node-RED.

## 🔧 Améliorations des modules existants

### Virtualisation, Conteneurs & OS
- [ ] **Linux host** :
  - Détecter les services gérés par d'autres modules (ex. : Docker).
  - Ajouter le déploiement de certains systèmes (comme dans Docker).
- [ ] **Docker** :
  - Affichage console.
  - Rendre les templates disponibles éditables (ajout de nouveaux modèles).
  - Déploiement sur le système au besoin et vérifier si des sous-services peuvent être déployés.
- [ ] **Proxmox** : Permettre la création et la modification de conteneurs LXC et de VM.
- [ ] **Bastion SSH** : Remplacer par un module **Remote** unifié (RDP, Telnet, SSH, VNC).

### Réseau, Web & Domotique
- [ ] **Appareils réseau** : Rendre les modèles d'appareils sous forme de templates importables.
- [ ] **OPNsense** : Dans l'onglet *Services & Systèmes*, donner plus de place à la section *Journaux* et moins à *Services & Démons*.
- [ ] **Web Server** :
  - Ajouter ACME / Let's Encrypt, reverse-proxy et HTTP/2.
  - Ajouter une option pour rattacher une API basée sur les BD du système.
  - Ajouter un interprêteur côté serveur pour chargé des données dans la page avant l'envoie (Balise API style PHP)
- [ ] **Home Assistant** :
  - Vérifier les mises à jour et l'état des applications (afficher la notification de mise à jour dans le Widget).
  - Étendre aux autres modules la mise à jour dynamique des Widgets lors d'un changement de configuration.

### Données & Visualisation
- [ ] **Base de données (MongoDB, MySQL, SQL Server, MariaDB)** : Enrichir les fonctionnalités disponibles.
- [ ] **Studio Graphique** : Utiliser les données provenant des bases de données.

### Améliorations diverses
- [ ] **Catégories de module** : Revoir les catégorie de certain module (Linux et Windows sont dans des catégories différente, Santé système est dans supervision...)

## ✨ Nouveaux modules à ajouter
- [ ] **API Builder**
- [ ] **Ceph**
- [ ] **Git**
- [ ] **Google Home & Fire TV** (partage, TTS, contrôle)
- [ ] **Node.js**
- [ ] **Serveur NFS, TFTP, S3, SFTP** (basé sur les dépôts de fichiers configurés, compatible satellite)
- [ ] **Web Editor** : Style pour monté un site avec des blocs.
- [ ] **Connecteur Slack**
- [ ] **SFTPGo**
- [ ] **SeaweedFS** Déployable automatiquement avec configuration
