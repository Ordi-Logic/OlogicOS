---
paths:
  - "core/backend/**"
  - "modules-pro/smb-server/**"
  - "modules-homelab/ftp-server/**"
  - "modules-homelab/web-server/**"
  - "modules-homelab/printers/**"
---

# Référence — Sous-systèmes du cœur

Contexte : `CLAUDE.md` §5 (index).

- **Hub d'intégrations (`core/backend/src/integrations/`) :** SMTP, S3, Drive, SFTP, notifications chiffrés (`crypto:rotate`). UI : `IntegrationPicker`.
- **Mises à jour GitHub (`core/backend/src/updater/`) :** SemVer strict, build en staging + chien de garde `updater-watchdog.mjs`. Docker : webhook uniquement. Détails : `docs/mise-a-jour.md`.
- **Catalogue de modules (`core/backend/src/modules-catalog/`) :** lots installation / mise à jour / retrait des modules optionnels depuis les dépôts publics, bascule et verrou partagés avec l'updater (`updater/switchover.js`), hash d'arbre git (`core/shared/lib/tree-hash.js`), `data/modules-lock.json`, réparation au démarrage, superviseur Docker (`scripts/docker-supervisor.mjs`), synchronisation des satellites (`satellites/modules-sync.js`). Dépôts par environnement seulement. Détails : `docs/catalogue-modules.md`.
- **Règles d'alertes (`core/backend/src/alerts/`) :** `alertDefinitions[]` dans le manifeste, Gatekeeper anti-battement dans `incident-center`. Détails : `docs/regles-alertes.md`.
- **Pilotes paresseux (`connectors/lazy.js`) :** `ssh2`, `net-snmp`, `mssql`, `pg`, `mysql2`, `oracledb`, `dockerode`, `ldapts` chargés à la première utilisation ; jamais d'import statique d'un pilote dans le code de production. Détails : `docs/scalabilite.md`.
- **Scalabilité (`core/backend/src/events/`, `write-buffer.js`) :** étalement déterministe, concurrence par protocole, circuit breaker, buffer d'écriture groupé. Détails : `docs/scalabilite.md`.
- **Vue mobile Pocket PWA :** contribution via `ui.pocket` et `useIsPocket()`. Détails : `docs/pocket-pwa.md`.
- **Premier démarrage & Setup Mode (`bootstrap/`, `setup/`) :** zéro config, `autoSecrets.js`, mode `setup-only` si Mongo injoignable, verrou atomique dès qu'un admin existe.
- **Licences hors-ligne Ed25519 (`licensing/`) :** `community` (5 instances actives), `pro`, `enterprise`. Quota 402 sur ajouts/réactivations uniquement (existant jamais coupé). Détails : `docs/licences.md`.
- **2FA TOTP, Duo Mobile & Coffre-fort (`auth/totp.js`, `auth/duo.js`, `vault/`) :** TOTP RFC 6238, Duo Push (Auth API, `username` = `_id`, skey chiffrée, fail-closed), postes de confiance, chiffrement enveloppe DEK par entrée (`vaultBindings`). Détails : `docs/2fa.md`, `docs/coffre-fort.md`.
- **Fournisseurs d'identité externes — Pro/Enterprise (`auth/external/`) :** LDAP/AD (bind + recherche à filtre échappé) et OIDC (code + PKCE), comptes créés au premier login (JIT) avec mappage groupes externes → rôle/groupes, secrets chiffrés (`idp:<id>:<champ>`), feature de licence `external-auth`. Détails : `docs/fournisseurs-identite.md`.
- **Fichiers & Ouverture inter-modules (`storage/`, `ui.fileOpener`) :** pilotes unifiés avec suite `conformance.js`. Détails : `docs/gestionnaire-fichiers.md`, `docs/editeur-de-fichiers.md`.
- **Impression réseau (`modules-homelab/printers`) :** interopérabilité via `ctx.mcp.callTool` (`printers_submit_document`). Détails : `modules-homelab/printers/CLAUDE.md`.
- **Serveurs Web (`listeners/`) :** partage de port par `Host`/SNI, lecture locale de fichiers (`serveAccess: read`) ; balises `<ol-data>` (bases attachées via `databases:resolve`) et API REST + Swagger réservées aux sites authentifiés. Détails : `docs/serveurs-web.md`.
- **Serveur SMB (`modules-pro/smb-server`) :** écoute TCP brute (`ctx.listeners.bindTcp`), dossiers = sources du gestionnaire de fichiers avec droits par dossier bornés par `shareAccess` (appelant `{ share: true, node }`, écriture possible). Détails : `docs/serveur-smb.md`, `modules-pro/smb-server/CLAUDE.md`.
- **Serveur NFS (`modules-pro/nfs-server`) :** NFSv3 TCP en JS pur (NFS+MOUNT sur un port, portmapper facultatif, `ctx.listeners.bindTcp`), exports = sources du gestionnaire de fichiers bornées par `shareAccess` ; AUTH_SYS non fiable → autorisation par IP réévaluée à chaque requête + `idmap` uid/gid → comptes OlogicOS (`squash`), pas de mot de passe ni de verrous, délégable aux satellites (`failover`/`replicated`). Détails : `docs/serveur-nfs.md`, `modules-pro/nfs-server/CLAUDE.md`.
- **Serveur FTP/FTPS (`modules-homelab/ftp-server`) :** passif seulement (aucun `PORT`/`EPRT`), ports de contrôle et passifs via `ctx.listeners.bindTcp`, arbre = racine facultative + sous-montages (chacun avec `userFolder`), FTPS explicite, comptes portail via `users:verify`. Détails : `docs/serveur-ftp.md`, `modules-homelab/ftp-server/CLAUDE.md`.
- **Serveur TFTP (`modules-pro/tftp-server`) :** UDP via `ctx.listeners.bindUdp` (cœur : un propriétaire par port, débit par IP, sessions éphémères plafonnées pour les TID), UNE source (`{ share: true, node }`), lecture seule par défaut, écriture = création sans écrasement, restrictions IP, catalogue de modèles de boot (netboot.xyz, iPXE, pxelinux, GRUB, WinPE) et aide DHCP (options 66/67/93). Détails : `docs/serveur-tftp.md`, `modules-pro/tftp-server/CLAUDE.md`.
- **Serveur SFTP (`modules-pro/sftp-server`, façade cœur `ssh-server/`) :** permission `ssh:serve` (`ctx.sshServer`, `ssh2` côté cœur uniquement), mêmes montages/sources et comptes que FTP, plus **clé SSH** (comptes locaux `accountKeys` + clés publiques du profil OlogicOS `sshPublicKeys`), clé d'hôte générée (chiffrée) ou du coffre `ssh_key`, aucun accès anonyme, sous-système SFTP seulement. Détails : `docs/serveur-sftp.md`, `modules-pro/sftp-server/CLAUDE.md`.
- **Satellites & Cluster — Enterprise (`satellites/`, `cluster/`) :** agent sortant HTTPS avec empreinte TLS épinglée (pas de MongoDB), délégation via `satelliteId` et `placement` (`single|failover|replicated`). Détails : `docs/satellites.md`, `docs/cluster.md`.
- **Déploiement d'applications (`core/backend/src/instances/deploy*.js`, `modules/app-catalog`) :** moteur du cœur (Docker, Compose, Linux/SSH, LXC, Windows) exposé par `ctx.deployments` ; recettes des manifestes, intégrées ou personnalisées ; instance créée si demandée et si le module lié est installé, sinon secrets générés au coffre. Fournisseurs : `composeDeployer` (`federation.composeDeploy`), `windowsExecutor` (`federation.windowsExec`), `hostProvisioner`. Détails : `docs/deploiement-instances.md`, `docs/catalogue-applications.md`.
