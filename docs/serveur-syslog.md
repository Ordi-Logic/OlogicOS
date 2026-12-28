# Serveur Syslog (`modules-homelab/syslog-server`)

## Réception
| Transport | Port par défaut | Cadrage |
|---|---|---|
| UDP | 514 | un datagramme = un message (16 Kio max, 10 000/s par source) |
| TCP | 514 | saut de ligne ou comptage d'octets (RFC 6587) |
| TLS | 6514 | idem, certificat serveur du Coffre-Fort (RFC 5425 sans certificat client) |

Formats lus : RFC 3164 et RFC 5424 ; une ligne non reconnue est gardée brute. Les lignes `filterlog` (OPNsense, pfSense) sont décodées en champs `fw.*`.

Les sockets appartiennent au cœur (`ctx.listeners`). Deux options ont été ajoutées pour ce module, disponibles à tous : limites UDP par port (`maxRequest`, `ratePerIp`, `recvBufferBytes`) et TLS sur `bindTcp`.

## Stockage (`mod_syslog_server_*`)
- `messages` : `receivedAt` (référence), `deviceTime`, `expiresAt`, `sourceIp`, `severity`, `facility`, `app`, `message`, `fw`. Exclue de la sauvegarde (`noBackup`).
- `rules`, `state` (dernière rétention appliquée).

L'index TTL porte sur `expiresAt` (`expireAfterSeconds: 0`), ce qui permet une durée par instance. Changer la durée recalcule `expiresAt` des messages existants. Un job de 10 min applique le plafond `maxMessages`.

## Débit
Écriture par lots (500 messages ou 1 s), file de 20 000 messages par instance. Au-delà de 5 000, la lecture TCP/TLS est suspendue ; au plafond, les messages sont abandonnés, comptés et signalés (`syslog-server.messages_dropped`).

La recherche par texte parcourt la période choisie (limite de 10 s) : sur de gros volumes, réduire la période ou filtrer par source et sévérité.

## Droits
Lecture pour tous les rôles sur les instances visibles ; vue en direct, sources refusées et règles modifiables : `admin`/`operator`. Outils MCP en lecture seule.

## Limites
Pas d'exécution sur satellite. Compteurs d'état et sources refusées en mémoire (remis à zéro au redémarrage).
