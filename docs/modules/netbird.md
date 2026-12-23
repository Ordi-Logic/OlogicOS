# NetBird

Module homelab : déploiement, configuration et surveillance d'un réseau [NetBird](https://docs.netbird.io) (VPN maillé WireGuard), et accès aux satellites.

## Instance
- **Serveur existant** : URL (vide = NetBird Cloud) et jeton d'accès (tableau de bord NetBird → Utilisateurs ; compte de service recommandé).
- **À déployer** : choisir une machine Linux (SSH) ou un hôte Docker **déjà déclaré**, enregistrer, puis onglet *Serveur* → *Déployer* (admin).

## Déploiement du serveur
Prérequis : domaine public pointant sur la machine ; 443/TCP et 3478/UDP joignables, 80/TCP libre ; Docker (avec Compose sur une machine Linux).
Conteneurs : `netbird-server` (management, signal, relais, STUN), `netbird-dashboard`, `netbird-traefik` (certificat Let's Encrypt). Fichiers dans `/opt/netbird` (Linux) ou volumes `netbird_*` (Docker).
- **Reverse proxy existant** : pas de Traefik ; tableau de bord sur le port 8080 et serveur sur 8081 (`127.0.0.1`, ou toutes les interfaces si une IP de proxy est donnée). Le proxy doit transmettre les chemins gRPC (`/signalexchange.SignalExchange/`, `/management.ManagementService/`, `/management.ProxyService/`) en h2c, `/relay`, `/ws-proxy/`, `/api` et `/oauth2` en HTTP ; 3478/UDP reste exposé directement.
- Le premier compte est créé automatiquement, son jeton (365 jours) est chiffré dans l'instance, puis la route de création est refermée.
- **Sauvegarde** : archive dans le volume `netbird_backups` de la machine. Elle contient la clé qui chiffre la base : protégez-la et copiez-la ailleurs.
- Le suivi du déploiement est en mémoire : un redémarrage d'OlogicOS pendant le déploiement le perd (relancer).

## Enrôlement
Machine Linux ou hôte Docker déclaré (admin), Windows par WinRM (identifiants non conservés), ou commande à copier. Chaque enrôlement crée une clé à usage unique valable 24 h. Sur un hôte Docker, la clé reste visible dans la configuration du conteneur (elle est déjà consommée).

## Satellites (édition Enterprise)
**Satellite → OlogicOS** (aucun port à ouvrir sur Internet côté maître) :
1. Onglet *Satellites* → *Préparer* (groupes `ologicos-master` / `ologicos-satellites`, politique TCP 3001).
2. Enrôler la machine OlogicOS dans `ologicos-master`, chaque site dans `ologicos-satellites`, puis *Préparer* à nouveau pour lire l'URL.
3. *Paramètres système → Satellites → Nouveau jeton* avec l'URL `https://<IP NetBird>:3001` et relancer la commande sur le satellite. L'empreinte TLS épinglée ne change pas.

**OlogicOS → réseau du site** : *Créer la passerelle* (pair du site + CIDR). Le client Linux active lui-même le routage IP ; s'il ne le peut pas (conteneur restreint), définir `net.ipv4.ip_forward=1` sur la machine.

**Enrôler une machine du site** : créer une seconde instance (même serveur et jeton) avec *Exécuter sur* = le satellite ; les machines proposées sont celles déclarées sur ce satellite.

## Limites
- La politique par défaut « All ↔ All » est signalée, jamais modifiée.
- L'API `routes` de NetBird (dépréciée) n'est pas gérée ; le formulaire ne modifie que les politiques à une seule règle entre groupes.
- Rien n'a encore été essayé contre un vrai serveur ni de vraies machines.
