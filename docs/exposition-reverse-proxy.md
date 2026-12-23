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
| `hostField` | Champ portant l'hôte (défaut : cible de l'instance). L'utilisateur peut saisir une autre « adresse amont » à l'activation (obligatoire si l'instance n'en porte pas, ex. Serveur Web). |
| `subdomain`, `path`, `healthPath` | Indications pour le fournisseur. |

## Opt-in

Rien n'est publié par défaut. L'activation se fait par instance, dans sa fiche (« Exposer via reverse proxy ») ou dans l'onglet « Services exposés » de Traefik. API : `GET /api/exposure`, `PUT /api/exposure/:moduleId/:instanceId/:exposeId` (propriétaire ou admin ; instance invisible = 404).

## Consommer (module fournisseur)

Permission `exposure:read` → `ctx.exposure.list({ moduleId? })` (expositions actives, sans config ni secret). Changement : événement `core.exposure.changed` (`events:subscribe`). Sur un satellite, un fournisseur ne voit que les expositions des instances exécutées par ce satellite.

La suppression d'une instance purge ses intentions. Un changement d'hôte ou de port n'émet pas d'événement : le fournisseur le rattrape par réconciliation périodique.
