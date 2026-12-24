# Registre d'exposition (reverse proxy)

Permet à un module de proposer la publication d'un service réseau, et à un module « fournisseur » (ex. `traefik`) de le publier. Le cœur ne connaît aucun fournisseur.

## Déclarer une exposition (module exposant)

Dans `module.json` :

```json
"exposes": [{ "id": "ui", "protocol": "http", "urlField": "baseUrl", "subdomain": "adguard" }]
```

| Champ | Rôle |
| --- | --- |
| `id`, `protocol` | Obligatoires. `http`, `https`, `tcp`, `udp`. |
| `port` / `portField` / `urlField` | Un seul : port fixe, champ de config portant le port, ou champ portant une URL (hôte, port, protocole déduits). |
| `hostField` | Champ portant l'hôte (défaut : cible de l'instance). L'utilisateur peut saisir une autre « adresse amont » à l'activation (prioritaire sur tout le reste). |
| `hostFrom: "node"`, `bindField` | Service écouté par OlogicOS (ex. Serveur Web). Hôte automatique : adresse d'écoute `bindField` si elle est précise, sinon `OLOGICOS_ADVERTISE_HOST`, sinon première IPv4 privée de la machine qui exécute l'instance (maître ou satellite ; rien en conteneur). Placement répliqué : une adresse par nœud (`hosts`, `nodeCount`), sauf adresse d'écoute précise ou saisie manuelle ; un nœud sans adresse connue est omis. Introuvable : « adresse de destination manquante » jusqu'à saisie manuelle. |
| `subdomain`, `path`, `healthPath` | Indications pour le fournisseur. |

## Répartition de charge

Une exposition `hostFrom: "node"` d'une instance répliquée fournit plusieurs adresses (`hosts`). `healthPath` désigne alors le chemin que le fournisseur interroge sur chaque nœud : il doit répondre 2xx sans authentification.

## Interface d'OlogicOS

Le cœur propose sa propre interface (`core` / `ologicos` / `ui`, HTTP, sous-domaine `ologicos`), visible et activable par les administrateurs seulement, depuis l'onglet « Services exposés » de Traefik. L'adresse amont est détectée comme pour `hostFrom: "node"` ; en Docker, renseigner `OLOGICOS_ADVERTISE_HOST` ou la saisir. Le port est `PORT`, ou `OLOGICOS_PUBLIC_PORT` s'il est publié autrement (renseigné par `docker-compose.yml`).

Réglages à faire avec l'exposition : `TRUST_PROXY=<IP du proxy>` (IP réelle des clients, limitation des connexions) et `COOKIE_SECURE=true` si tout l'accès passe en HTTPS (la connexion en HTTP direct ne fonctionne alors plus).

## Opt-in

Rien n'est publié par défaut. L'activation se fait par instance, dans sa fiche (« Exposer via reverse proxy ») ou dans l'onglet « Services exposés » de Traefik. API : `GET /api/exposure`, `PUT /api/exposure/:moduleId/:instanceId/:exposeId` (propriétaire ou admin ; instance invisible = 404).

## Consommer (module fournisseur)

Permission `exposure:read` → `ctx.exposure.list({ moduleId? })` (expositions actives, sans config ni secret). Changement : événement `core.exposure.changed` (`events:subscribe`). Sur un satellite, un fournisseur ne voit que les expositions des instances exécutées par ce satellite.

La suppression d'une instance purge ses intentions. Un changement d'hôte ou de port n'émet pas d'événement : le fournisseur le rattrape par réconciliation périodique.
