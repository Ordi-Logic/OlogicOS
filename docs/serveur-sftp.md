# Serveur SFTP (`modules-pro/sftp-server`)

Serveur SFTP (SSH File Transfer Protocol) qui expose des sources du gestionnaire de fichiers. Calqué sur le [Serveur FTP](serveur-ftp.md) : mêmes montages (racine facultative + sous-dossiers, droits et comptes par montage, option « sous-dossier par utilisateur »), mêmes plafonds de partage des sources, mêmes comptes — avec en plus l'**authentification par clé SSH**.

## Mise en route
1. Ajoutez une instance du module **Serveur SFTP**, définissez au moins un montage et un compte.
2. Port par défaut **2222** (sans droits root). Le port 22 est possible s'il n'est pas déjà pris (Docker : publiez-le ; service systemd : `CAP_NET_BIND_SERVICE`).
3. Relevez l'**empreinte de la clé d'hôte** (onglet État) et comparez-la à celle affichée par votre client à la première connexion.

```bash
sftp -P 2222 alice@hôte
sftp -P 2222 -i ~/.ssh/id_ed25519 alice@hôte
```

## Authentification
Pas d'accès anonyme : un compte est toujours exigé.

| Mode | Mot de passe | Clé SSH |
| :--- | :--- | :--- |
| `users` (comptes locaux) | `accounts` (`nom:motdepasse`, 8 caractères min., secret chiffré) | `accountKeys` (`nom ssh-ed25519 AAAA… commentaire`, une par ligne) |
| `ologicos` (+ comptes locaux) | mot de passe du portail (vérifié par le cœur) | clés publiques du **profil** : Profil → Identifiants → « Clés publiques SSH » |

- `allowedMethods` : mot de passe et clé, mot de passe seulement, ou clé seulement. Un compte peut n'avoir qu'une clé.
- Types de clés admis : ed25519, ecdsa (nistp256/384/521), RSA ≥ 2048 bits. Les clés sont validées par le cœur.
- Comptes OlogicOS avec 2FA : refusés (mot de passe **et** clé) sauf option `allowTwoFactor`, le SFTP ne portant pas de second facteur. Comptes inactifs : absents. Un compte `serviceOnly` reste utilisable.
- Verrouillage progressif par (compte, IP) : 5 échecs → 30 s, doublement jusqu'à 15 min. Journal d'authentification (`access`, 14 jours) : méthode et raison, jamais de mot de passe ni de clé ; adresses IP réservées aux admins.

## Clé d'hôte
- `generated` : ed25519 créée au premier démarrage, conservée chiffrée. « Régénérer la clé d'hôte » (onglet État, admin) change l'empreinte : les clients devront la ré-approuver ; les sessions ouvertes sont fermées ; événement `sftp-server.hostkey_changed`.
- `vault` : clé privée OpenSSH d'une entrée `ssh_key` du coffre-fort (emplacement « Clé d'hôte SSH »).

## Limites et sécurité
- Sous-système SFTP seulement : **shell, exec, pty, forwarding et agent sont refusés**. Pas de SCP, pas de liens symboliques.
- Écriture : fichier temporaire (0600, `maxFileMb`) envoyé à la source à la fermeture du fichier ; une écriture refusée (taille, droits) n'est pas publiée. `chmod`/`chown`/`utimes` sont acceptés sans effet.
- Chemins : `..` résolu lexicalement et borné à la racine ; point de montage, racine et montages en lecture seule non modifiables ; erreurs de pilote jamais renvoyées au client.
- Limites : `maxConnections`, `maxPerIp`, `connectionsPerMin`, `idleTimeoutSec`, `ipAllow`/`ipDeny`.
- Architecture : le protocole est porté par le cœur (`core/backend/src/ssh-server/`, permission `ssh:serve`, `ctx.sshServer`) ; le module n'importe pas `ssh2`. Le socket est fourni par `ctx.listeners.bindTcp`.
- **Satellites et réplication** : délégable (`ssh:serve` est pontée, le satellite ouvre lui-même le port) et placement `failover` / `replicated` (comme FTP/SMB). Comptes, clés et mots de passe viennent de la configuration de l'instance ; la **clé d'hôte générée est stockée dans cette configuration** (`hostKeyPem`, secret chiffré), donc tous les nœuds présentent la même empreinte (pas d'avertissement « host key changed » à la bascule). Si deux nœuds créent la clé en même temps, la dernière écrite l'emporte et chacun converge en moins d'une minute. Les sources de stockage doivent être disponibles sur tous les nœuds ; le disque local n'est pas synchronisé et les écritures ne sont pas coordonnées (préférer un stockage réseau partagé).

## MCP
`sftp_server_get_status`, `_get_stats`, `_check_config`, `_tail_auth_log` (lecture seule), `sftp_server_reload_server`. Aucun outil ne crée ni ne révèle de compte, de clé ou de clé d'hôte privée. Recettes Co-Pilote : `sftp-health`, `sftp-usage`.
