# Serveur de fichiers SMB (`smb-server`)

Module de catégorie **Serveur** qui expose en **SMB 2.1 / 3.0 / 3.0.2** (Windows, macOS, Linux `mount.cifs`, `smbclient`) des fichiers issus des sources du gestionnaire de fichiers. **Une instance = un serveur de partage**, dont les dossiers sont des *points de montage*.

## Points de montage et droits

Chaque dossier du partage vient d'une source différente :

| Dossier | Source | Droit du dossier |
|---|---|---|
| `\FOLDER1` | GridFS (instance `file-manager`) | Lecture seule |
| `\FOLDER2` | Disque local (instance `file-manager`) | Lecture / écriture |

Pour chaque dossier : nom, source, **sous-dossier** de la source (optionnel), droit (`none` / `read` / `write`) et, en mode protégé, **comptes autorisés** (vide = tous ; un dossier réservé est invisible aux autres comptes).

Le droit effectif est `min(droit du dossier, plafond de la source)` :

- **Plafond de la source** : champ **« Serveurs de fichiers (plafond) »** (`shareAccess` : `none` par défaut, `read`, `write`) de l'instance `file-manager`. Une source à `none` n'est jamais partageable ; elle doit en outre lister `smb-server` dans **« Serveurs autorisés »** (`shareModules`).
- **Invité** : lecture seule, sauf si « Autoriser l'écriture aux invités » est coché (déconseillé).

## Authentification

- **Public** (`guest`) : aucun mot de passe. Les clients Windows récents refusent par défaut les accès invités (signature non possible) : activez la stratégie « Activer les ouvertures de session d'invité non sécurisées » ou utilisez le mode protégé.
- **Protégé** (`users`) : comptes locaux au serveur (champ `accounts`, une ligne `nom:motdepasse`, 8 caractères minimum). Authentification **NTLMv2** ; NTLMv1 et l'anonyme sont refusés ; **signature obligatoire** par défaut (réglable). Verrouillage progressif par compte et par IP (5 échecs → 30 s, doublement jusqu'à 15 min), événement `smb-server.auth_failures`. Les mots de passe sont chiffrés au repos par le cœur et jamais réaffichés ; pour modifier les comptes, saisir la liste complète. Le mot de passe d'un compte du portail OlogicOS (argon2) n'est pas réutilisable : NTLM exige un secret partagé.
- **Comptes OlogicOS** (`ologicos`) : comptes locaux **et** comptes du portail, choisis par identité (champ `ologicosUsers`, liste d'identifiants). Le mot de passe SMB est **porté par la fiche de l'utilisateur**, un seul pour tous les partages : chacun le définit lui-même dans « Mon profil » (le module n'a pas d'onglet dédié) ; un administrateur ne peut ni le définir ni le retirer, il voit seulement s'il est défini. Le formulaire d'instance choisit les utilisateurs autorisés dans une liste (ajout par sélecteur, retrait par ligne). Seul le hash NT est conservé, chiffré par le cœur (AES-256-GCM, AAD `user:<id>:smb`, re-chiffré par `crypto:rotate`) ; il est équivalent à un mot de passe pour SMB, d'où le chiffrement. Le nom de connexion est le `username` OlogicOS (ou l'email à défaut). Un compte désactivé, supprimé ou sans mot de passe SMB n'a pas accès (appliqué au cycle de 10 s ; un changement de mot de passe ferme les sessions ouvertes). **Groupes** : `ologicosGroups` autorise les membres actifs de groupes du portail (ils doivent définir leur mot de passe SMB). Voir `docs/groupes-utilisateurs.md`. Permissions `users:resolve` et `users:credential`.
- **Dossier racine** : chaque point de montage peut cibler un sous-dossier de sa source, saisi ou choisi dans un navigateur de dossiers (`GET /browse`).
- Filtrage par IP/CIDR (autoriser / refuser), plafond de connexions simultanées et de connexions par IP et par minute.

## Port

Défaut **445** (standard SMB), autorisé par la plage `OLOGICOS_SERVER_PORT_RANGE` (défaut `1-65535`). En Docker, publiez `"445:445"` : l'image donne `CAP_NET_BIND_SERVICE` au binaire `node`, l'utilisateur non-root peut ouvrir ce port. Hors Docker, accordez la capacité (`setcap cap_net_bind_service+ep $(command -v node)`) ou redirigez 445 vers un port élevé. Si un autre service SMB (Samba, Windows) occupe déjà 445 sur l'hôte, l'instance passe `down` (`PORT_IN_USE`) : choisissez un autre port. Windows ne se connecte par défaut qu'au port 445 (les versions récentes acceptent `net use … /TCPPORT:`) ; Linux/macOS acceptent un port quelconque (`mount -t cifs -o port=…`, `smbclient -p`).

## Plusieurs instances sur un même port et liste des partages

Une instance = un partage (`Nom du partage`). Plusieurs instances d'un même nœud peuvent utiliser **le même port** (par exemple 445) : le module désigne l'une d'elles comme propriétaire de l'écoute (le cœur ne connaît qu'un propriétaire par port), qui passe automatiquement à une autre instance si elle est désactivée ou supprimée. `\\hôte\` (sans nom de partage) affiche alors les partages disponibles (service `srvsvc` du tube `IPC$`, `smbclient -L`, `net view`) : les partages publics, et les partages à comptes **seulement après identification** d'un compte qui leur appartient. Chaque partage garde ses propres dossiers, comptes, droits, plafonds IP et limites.

- Deux instances du même port ne peuvent pas porter le même nom de partage (insensible à la casse) : la seconde passe `down` (`SHARE_NAME_DUPLICATE`).
- Le nom du serveur et le groupe de travail annoncés sont ceux de la plus petite instance du port.
- Authentification : le partage n'est connu qu'à la connexion d'arbre, le compte est donc vérifié dans chaque partage à comptes qui le connaît ; un compte connu avec un mauvais mot de passe est refusé (jamais de repli invité), un utilisateur inconnu ou anonyme n'accède qu'aux partages publics. Un compte n'accède qu'aux partages dont il fait partie.
- Signature : un client ne signe que si le serveur l'annonce, et un invité ne sait pas signer. La signature n'est donc **imposée** que si aucun partage public n'est servi sur le port et qu'au moins un partage à comptes l'exige ; avec un partage public sur le même port elle reste « activée » (utilisée si le client la propose). Pour des comptes avec signature obligatoire, séparez-les sur un autre port.
- Port sans instance : aucune instance appliquée = le port est fermé (inaccessible).

## Comportement et limites

- Les écritures sont **tamponnées dans un fichier temporaire** puis envoyées au stockage à la **fermeture** du fichier (les pilotes GridFS, S3, SFTP… n'écrivent pas par décalage). Une coupure réseau avant la fermeture perd l'écriture en cours. Taille maximale réglable (`maxFileMb`).
- Pas de verrous de fichiers réels, pas d'oplocks/leases, pas de notification de changement, pas de chiffrement SMB3 ni de SMB 3.1.1 (les clients négocient 3.0.2). Pas de listage des partages (`net view`) : indiquez le nom du partage.
- Les noms sont insensibles à la casse côté client ; les caractères et noms invalides pour Windows (`:` flux alternatifs, jokers, `..`) sont refusés.
- L'espace libre affiché est fictif.

## Satellites et cluster

- **Satellite** : l'instance peut être assignée à un satellite (« Exécuter sur »). Le serveur y ouvre son port et lit/écrit **localement** les sources assignées à ce même satellite (règle « même nœud », `satellite/storage-local.js`). GridFS n'est utilisable depuis un satellite que si la source déclare une **MongoDB externe** (`mongoUri`). Le serveur continue de servir si le lien avec le maître est coupé (les comptes sont un secret d'instance déjà livré au satellite).
- **Comptes OlogicOS sur un satellite** : l'identification fonctionne à l'identique. Le satellite relit le hash NT des comptes autorisés auprès du maître (pont `users:credential`, borné aux comptes `ologicosUsers` des instances de CE satellite, livré comme un secret d'instance) ; le mot de passe SMB se définit toujours dans « Mon profil » sur le maître. Voir `docs/satellites.md`.
- **Cluster** (`failover` / `replicated`, voir `docs/cluster.md`) : chaque nœud ouvre son propre port. Les sources de **tous** les dossiers doivent être disponibles sur tous les nœuds du serveur (`SOURCE_NOT_ON_NODES`). Les points d'entrée par nœud sont à `GET /api/modules/smb-server/instances/:id/endpoints` pour un répartiteur externe.
- **Attention** : OlogicOS ne synchronise pas un disque local entre nœuds et ne coordonne pas les écritures concurrentes. En réplication, préférez un stockage réseau partagé (SMB, NFS, S3, GridFS externe) ou des dossiers en lecture seule.

## Alertes et outils MCP

Alertes : `server_down`, `bind_failed`, `source_unreachable`, `auth_failures` (seuil par minute). Outils : `smb_server_get_status`, `_get_stats`, `_check_config`, `_tail_auth_log` (adresses IP masquées) en lecture seule ; `smb_server_reload_server` (`destructive:false`). Aucun outil ne crée ni ne révèle de compte ou de mot de passe.

## Pour développeurs

Le service d'écoute du cœur expose `ctx.listeners.bindTcp(id, { port, bindAddress, handler(socket, { clientIp }) })` / `unbindTcp` / `validateTcp` (permission `net:listen`) : un seul propriétaire par port, jamais le port d'un site HTTP(S) ni un port refusé par la politique. L'interface de fichiers accepte l'appelant `{ share: true, node }` (plafond `federation.files.shareAccessKey`, jusqu'à `write`) en plus de `{ serve: true, node }` (publication web, lecture seule).

## Sous-dossier par utilisateur (`userFolder`)

Option par dossier (modes `users` et `ologicos`, refusée en `guest`) : chaque utilisateur est enraciné dans `<sous-dossier de la source>/<dossier>` et ne voit pas les fichiers des autres. Le nom du dossier est un **identifiant stable**, jamais le login : `user-<id>` pour un compte OlogicOS (l'id interne ne change pas quand le nom de connexion change) et `acct-<nom>` pour un compte local (renommer un compte local crée un nouveau dossier). Le dossier (et la racine) est créé au premier accès si le droit effectif est l'écriture ; en lecture seule il apparaît vide. Les invités ne voient pas ce dossier.
