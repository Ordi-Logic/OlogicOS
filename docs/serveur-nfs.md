# Serveur de fichiers NFS (`nfs-server`)

Module de catégorie **Serveur** qui expose en **NFSv3 (TCP)** des fichiers issus des sources du gestionnaire de fichiers, à des clients Linux/Unix/macOS (`mount -t nfs`). Moteur en JavaScript pur (aucun démon NFS à installer), même principe que `smb-server`. **Une instance = un serveur NFS**, dont les dossiers sont des *exports*.

## Exports et droits

| Export | Source | Droit |
|---|---|---|
| `/data` | Disque local (instance `file-manager`) | Lecture / écriture |
| `/archives` | GridFS (instance `file-manager`) | Lecture seule |

Pour chaque export : nom (`/nom`), source, **sous-dossier** de la source (optionnel), droit (`none` / `read` / `write`), adresses autorisées/refusées propres à l'export, comptes autorisés (vide = tous) et **sous-dossier par compte** (`userFolder`).

Le droit effectif est `min(droit de l'export, plafond de la source, rôle du compte)` :

- **Plafond de la source** : champ **« Serveurs de fichiers (plafond) »** (`shareAccess`) de l'instance `file-manager` ; la source doit lister `nfs-server` dans **« Serveurs autorisés »** (`shareModules`).
- **Rôle** : un compte `viewer` est en lecture seule. **Anonyme** : lecture seule sauf « Autoriser l'écriture aux accès anonymes ».

## Identification

NFSv3 en `AUTH_SYS` : le client **déclare** son uid/gid, le serveur ne peut pas le vérifier. La sécurité repose donc d'abord sur l'**adresse IP** (filtrage instance + export, réévalué à chaque requête), puis sur la correspondance d'identité :

- **Anonyme** (`guest`) : tout client dont l'IP est autorisée accède aux exports, en lecture seule (écriture si autorisée). À réserver à des réseaux de confiance.
- **Comptes OlogicOS** (`idmap`) : lignes `uid[:gid]=idUtilisateur` ; l'uid déclaré par le client prend les droits du compte OlogicOS correspondant. Compte inactif, supprimé ou « service seulement » = accès refusé. Un uid non listé est refusé, sauf « Accepter les uid non reconnus en anonyme ».
- **Écrasement** (`squash`) : `root` (défaut : l'uid 0 n'est jamais mappé, il devient anonyme/refusé), `all` (tout le monde anonyme), `none`.
- Aucun mot de passe NFS n'existe : le module n'a ni compte local ni secret. Les identifiants d'utilisateur sont les seules données de correspondance (non secrètes).

## Ports et montage

- **Port** NFS + MOUNT : un seul port TCP (défaut 2049). **Portmapper** optionnel (`portmapPort`, 111) : sans lui, monter avec `-o port=2049,mountport=2049`.
- Le port est lié par `ctx.listeners.bindTcp` (politique de ports du cœur) ; en Docker, publier 2049 (et 111 si le portmapper est activé).

```sh
mount -t nfs -o vers=3,proto=tcp,nolock,port=2049,mountport=2049 hote:/data /mnt/data
```

`nolock` est requis : les verrous (NLM/NSM) ne sont pas pris en charge.

## Écriture

Les pilotes de stockage (GridFS, S3, SFTP…) n'écrivent pas par décalage : les écritures sont tamponnées dans un fichier temporaire (0600) envoyé à la source sur `COMMIT`, écriture stable, inactivité (4 s) ou renommage/suppression. Un fichier existant modifié partiellement est d'abord rapatrié en entier. La taille est bornée (`maxFileMb`). À chaque démarrage ou bascule, le *write verifier* change : les clients renvoient leurs données non validées.

## Satellites, failover, réplication

`satellite.placement.modes = ["failover", "replicated"]` : l'instance peut être hébergée par un satellite (`satelliteId`) et placée en `failover` (un seul nœud actif) ou `replicated` (tous les nœuds servent). Chaque source d'un export doit être disponible sur **tous** les nœuds du placement. Les *file handles* de chemins courts (≤ 53 octets) sont indépendants du nœud : après une bascule, les clients continuent sans remonter. Les chemins plus longs doivent être relus par `LOOKUP` (`ESTALE`). Le disque local n'est pas synchronisé entre nœuds : en réplication, préférer un stockage réseau commun ou des exports en lecture seule. Voir `docs/cluster.md`, `docs/satellites.md`.

## Limites

NFSv3 seulement (pas de NFSv4, Kerberos, UDP, verrous, liens symboliques/matériels, `mknod`). `chmod`/`chown` sont ignorés (droits fixés par le serveur). Hors périmètre : quotas, ACL POSIX.

## Outils MCP

`nfs_server_get_status`, `get_stats`, `check_config`, `list_exports`, `show_idmap`, `tail_access_log` (lecture seule, adresses IP masquées) et `reload_server`. Aucun ne crée ni ne révèle de secret.

## Événements et alertes

`nfs-server.server_down|server_recovered|bind_failed|bind_recovered|source_unreachable|source_recovered|access_denied|stats` ; règles d'alerte pour `server_down`, `bind_failed`, `source_unreachable` et `access_denied` (seuil réglable).
