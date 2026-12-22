# Serveur FTP / FTPS (`ftp-server`)

Module de catégorie **Serveur** qui expose en **FTP** (mode passif) et **FTPS explicite** (`AUTH TLS`) des fichiers issus des sources du gestionnaire de fichiers. **Une instance = un serveur** (un port de contrôle, une plage passive).

## Racine et points de montage

L'arbre du serveur se compose de :

| Chemin de montage | Rôle |
|---|---|
| *(vide)* | **Racine `/`** : une source (et un sous-dossier) servis à la racine. Facultative : sans racine, `/` est un dossier virtuel qui ne liste que les montages. |
| `docs`, `media/photos`… | **Sous-montages** (4 niveaux max) : se superposent à l'arbre, vers une autre source. Ils masquent le dossier homonyme de leur parent ; les dossiers intermédiaires (`media/`) sont créés virtuellement. |

Chaque montage a sa **source**, son **sous-dossier** de source, son **droit** (`none` / `read` / `write`), ses **comptes autorisés** (vide = tous ; un montage réservé est invisible aux autres) et son option **sous-dossier par utilisateur** (`userFolder`, forcé ou non, indépendante d'un montage à l'autre : la racine peut être isolée par utilisateur tandis qu'un montage `shared` ne l'est pas).

- Droit effectif = `min(droit du montage, plafond de la source)`. Le plafond est le champ « Serveurs de fichiers (plafond) » (`shareAccess`) de l'instance `file-manager` ; `none` = jamais partageable. La source doit aussi lister `ftp-server` dans « Serveurs autorisés » (`shareModules`). Les anonymes sont en lecture seule sauf « Autoriser l'écriture aux invités ».
- Sous-dossier utilisateur : identifiant **stable** (`user-<id>` pour un compte OlogicOS, `acct-<nom>` pour un compte local, jamais le login), créé au premier accès en écriture ; refusé en mode public.
- Un point de montage (et ses dossiers virtuels) ne peut être ni supprimé, ni renommé, ni recréé ; un renommage ne traverse jamais deux montages (550).

## Authentification

- **Public** (`guest`) : utilisateur `anonymous` (ou `ftp`), n'importe quel mot de passe.
- **Protégé** (`users`) : comptes locaux (`nom:motdepasse`, 8 caractères minimum, `anonymous`/`ftp` réservés), chiffrés au repos et jamais réaffichés. Verrouillage progressif par compte et IP (5 échecs → 30 s, doublement jusqu'à 15 min), 5 échecs par connexion, événement `auth_failures`. Le **journal d'authentification** (onglet « Authentifications », outil `ftp_server_tail_auth_log`) indique la **raison** de chaque refus (`UNKNOWN_USER`, `BAD_PASSWORD`, `TWO_FACTOR`, `INACTIVE`, `NO_PASSWORD`, `LOCKED`…) ; le client FTP, lui, ne reçoit toujours qu'un `530` générique.
- **Comptes OlogicOS** (`ologicos`) : comptes locaux **et** comptes du portail (liste d'utilisateurs). La connexion utilise le `username` (ou l'email) et le **mot de passe du portail**, vérifié par le cœur (permission `users:verify`). Les comptes avec **2FA activée** sont refusés par défaut (le FTP ne peut pas porter de second facteur) ; l'option **« Autoriser les comptes avec 2FA »** (`allowTwoFactor`, décision explicite de l'administrateur, à combiner avec FTPS obligatoire) les accepte sur leur seul mot de passe du portail ; un compte désactivé est ignoré (appliqué toutes les 10 s). Des **groupes** du portail peuvent être choisis à la place (ou en plus) de comptes individuels (`ologicosGroups`) : leurs membres actifs, comptes de service compris, sont autorisés. Voir `docs/groupes-utilisateurs.md`.
- **Activez FTPS** : sans lui, FTP transmet le mot de passe en clair (surtout celui du portail).

## FTPS

`tlsMode` : `off`, `optional` (FTPS proposé) ou `required` (toute connexion en clair, y compris les données sans `PROT P`, est refusée). Le certificat se choisit dans le coffre-fort (comme le module `web-server`) **ou** est **auto-signé** (`tlsSource: selfsigned`) : ECDSA P-256 généré par le serveur (SAN = adresse annoncée + `localhost`), valable 825 jours, conservé chiffré dans la base de l'instance, renouvelé automatiquement à moins de 30 jours de l'échéance et régénérable à la demande (bouton « Régénérer le certificat », `POST /instances/:id/self-signed`, admin). Sur un satellite (aucune clé maîtresse locale) il reste en mémoire et est régénéré au redémarrage. Les clients affichent un avertissement tant qu'ils ne l'ont pas approuvé. TLS 1.2 minimum. Clients : FileZilla (« FTP explicite sur TLS »), `lftp`, `curl --ssl-reqd`. L'alerte `cert_expiring` prévient 14 jours avant l'expiration.

## Ports

- **Contrôle** : défaut **21**, autorisé par `OLOGICOS_SERVER_PORT_RANGE`. En Docker, publiez `"21:21"` (le binaire `node` a `CAP_NET_BIND_SERVICE`) ; hors Docker, `setcap cap_net_bind_service+ep $(command -v node)` ou un port élevé. Installation **systemd** (`install.sh`, satellite compris) : l'unité porte `AmbientCapabilities=CAP_NET_BIND_SERVICE` ; pour un service installé avant 0.15.1, créez `/etc/systemd/system/<service>.service.d/bind.conf` avec `[Service]` + `AmbientCapabilities=CAP_NET_BIND_SERVICE`, puis `systemctl daemon-reload && systemctl restart <service>`.
- **Passif** : un port de la plage `passiveMinPort`–`passiveMaxPort` (défaut 50000–50100, 1000 max) est ouvert **par transfert**, n'accepte qu'une connexion venant de l'IP du client, puis est refermé. Publiez la plage (Docker : `"50000-50100:50000-50100"`, pare-feu, NAT). Derrière un NAT, renseignez l'adresse annoncée (`publicHost`, IPv4 ou nom). **Satellite Docker** (surtout en `replicated`/`failover`, où chaque nœud a sa propre adresse) : définissez `OLOGICOS_PUBLIC_HOST=<IP ou nom de l'hôte Docker>` dans l'environnement du conteneur satellite ; c'est le repli quand `publicHost` est vide (le réglage de l'instance reste prioritaire). Sans aucune des deux, un processus en conteneur annonce l'IP du conteneur : l'instance passe en `degraded` avec l'alerte `PASV_ADDRESS_UNSET`. Plage épuisée : réponse 425.
- Le **mode actif** (`PORT`/`EPRT`) n'est pas pris en charge (réponse 502) : il imposerait des connexions sortantes et ouvre la porte aux attaques par rebond.

## Comportement et limites

- Commandes : `USER PASS QUIT SYST FEAT OPTS TYPE MODE STRU NOOP PWD CWD CDUP LIST NLST MLSD MLST STAT SIZE MDTM RETR STOR APPE DELE MKD RMD RNFR RNTO REST EPSV PASV AUTH PBSZ PROT ABOR`. Noms en UTF-8, sensibles à la casse.
- Les écritures sont **tamponnées dans un fichier temporaire** puis envoyées au stockage à la fin du transfert ; une coupure réseau avant la fin perd l'écriture en cours. `REST` ne s'applique qu'au téléchargement. Taille maximale réglable (`maxFileMb`).
- Filtrage IP/CIDR, connexions simultanées (globales et par IP), connexions par IP et par minute, délai d'inactivité.
- Pas de quotas, pas de verrous, pas de FTPS implicite (990), pas de `MFMT`/`HASH`.

## Satellites et cluster

Même modèle que le serveur SMB (`docs/serveur-smb.md`) : l'instance peut s'exécuter sur un satellite (sources du même nœud), ou en `failover` / `replicated` (les sources de **tous** les montages doivent exister sur tous les nœuds ; le disque local n'est pas synchronisé). Les comptes OlogicOS fonctionnent aussi sur un satellite : le mot de passe du portail y est vérifié par le maître (pont `users:verify`, voir `docs/satellites.md`), limité aux comptes listés dans les instances de ce satellite.

## Alertes et outils MCP

Alertes : `server_down`, `bind_failed`, `source_unreachable`, `auth_failures` (seuil par minute), `cert_expiring`. Outils : `ftp_server_get_status`, `_get_stats`, `_check_config`, `_tail_auth_log` (IP masquées) en lecture seule ; `ftp_server_reload_server` (`destructive:false`). Aucun outil ne crée ni ne révèle de compte ou de mot de passe.

## Pour développeurs

Permission `users:verify` → `ctx.users.verifyPassword(id, motDePasse)` → `{ ok }` (jamais de hash ; inactif/inconnu/2FA = `ok:false`, temps égalisé). Écoute : `ctx.listeners.bindTcp` pour le contrôle et chaque port passif. Détails d'architecture : `modules-homelab/ftp-server/CLAUDE.md`.

Voir aussi : [Serveur SFTP](serveur-sftp.md) (même modèle de montages, authentification par clé SSH).
