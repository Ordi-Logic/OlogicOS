# Module Traefik (Pro)

Installe et administre Traefik v3, et publie les services exposés (`docs/exposition-reverse-proxy.md`).

## Modes

- **Docker** : hôte déclaré dans `docker-manager`. Conteneur `ologicos-traefik-<id>`, volume nommé du même nom ; configuration déposée par `putArchive`. Le socket Docker n'est pas monté.
- **Natif** : hôte Linux fédéré (SSH), root ou sudo sans mot de passe, systemd. Binaire officiel vérifié par somme SHA-256, unité `ologicos-traefik`, configuration dans `/etc/ologicos-traefik` (0600). Une seule instance par hôte.

## Traefik déjà installé

Mode « Traefik déjà installé » : surveillance par l'API (URL, utilisateur, mot de passe) et, en option, publication.

- La publication exige `providers.file.directory` (un `providers.file.filename` seul ne convient pas). OlogicOS n'y écrit que `ologicos-<instance>.yml` ; la configuration existante n'est pas modifiée.
- Par Docker : écriture dans le conteneur nommé. Dossier monté en `:ro` : publier par SSH avec le chemin côté hôte.
- Par SSH : le fichier reprend le propriétaire du dossier, en 0644 si le dossier est lisible par tous, sinon 0640.
- Après écriture, un middleware témoin est recherché dans l'API ; absent, le fichier est retiré (ou la version précédente remise).
- « Arrêter la publication » supprime le fichier (Docker : il est vidé). À faire avant de supprimer l'instance.
- Surveillance seule pour les installations joignables uniquement par l'API (Kubernetes, appliance). TCP/UDP non publiés.
- Objets manuels préfixés `ol-m-` dans le fichier.

## Droits

Installer, appliquer à une nouvelle cible et désinstaller : **admin** (cela donne root sur l'hôte). La réconciliation automatique, les opérateurs et l'IA ne font que repousser la configuration d'une installation existante, sur la même cible.

## Configuration générée

Deux fichiers JSON (YAML valide) : `traefik.yml` (entrypoints, ACME) et `dynamic.yml`, entièrement reconstruit à chaque application (routes manuelles + expositions `ol-…`). Ne pas le modifier à la main.

L'API Traefik est publiée sur un port dédié (8099 par défaut), protégée par authentification basique, **en HTTP** : réservez ce port au réseau d'administration.

Les routes publiées écoutent en HTTPS avec redirection depuis HTTP. Sans ACME, Traefik présente son certificat auto-signé.

## Limites connues

- TCP/UDP : un port d'écoute par service (port amont par défaut) ; ajouter ou retirer un port recrée le service (courte coupure).
- DNS-01 : fournisseurs à jeton unique (Cloudflare, DigitalOcean, Hetzner, Gandi, DuckDNS).
- Expiration suivie pour les certificats ACME seulement (toutes les 6 h, alerte sous 14 jours), si l'adresse de Traefik est une IPv4 privée.
- Supprimer l'instance ne désinstalle pas Traefik : désinstaller d'abord.

## Serveur Web derrière Traefik

Saisir l'adresse de la console (ou du satellite) comme adresse amont. Le site doit être « par défaut » ou lister le nom publié dans ses noms d'hôte, et la redirection HTTPS du site doit être désactivée si Traefik l'appelle en HTTP.

## Satellites

Le module est délégable : l'hôte Docker ou Linux doit être assigné au même satellite. La resynchronisation y passe par le job de santé (60 s).

## Plusieurs domaines

Les réglages de l'instance acceptent un **domaine de base** (par défaut) et des **domaines supplémentaires** (`extraDomains`, séparés par des virgules, 10 max). Dans l'onglet « Services exposés », chaque service choisit son domaine (`domain` dans l'intention d'exposition du cœur) ; vide = domaine de base. Un domaine retiré des réglages écarte l'exposition (motif `unknown_domain`), sans repli silencieux. Les routes manuelles gardent leur nom d'hôte libre.
