# Module `mobile-devices` — protocole de l'application mobile

Base : `<serveur>/api/modules/mobile-devices`. HTTPS uniquement.

## Appairage
1. Dans la console, **Ajouter un téléphone** produit un QR : `{"v":1,"url":"https://…","code":"…"}` (code : 5 min, une seule fois).
2. L'application envoie `POST /pair` : `{ "code", "name"?, "device"?: { manufacturer, model, androidVersion, appVersion } }`.
3. Réponse 201 : `{ "token", "deviceId", "name", "telemetryMin" }`. Le jeton n'est rendu qu'une fois.

Erreurs : `401 INVALID_CODE`, `402 LICENSE_INSTANCE_LIMIT_REACHED` (générer un nouveau code après avoir libéré une place).

## Télémétrie
`POST /device/telemetry` avec `Authorization: Bearer <token>` :
```json
{ "samples": [ { "at": "2026-12-28T12:00:00Z", "battery": { "level": 80, "charging": false }, "storage": { "freeBytes": 1000, "totalBytes": 4000 } } ],
  "device": { "appVersion": "0.1.0" } }
```
1 à 100 mesures par envoi (mesures gardées pendant une coupure) ; un renvoi ne crée pas de doublon. Les mesures datées de plus de 5 minutes dans le futur ou plus vieilles que la rétention sont ignorées.
Réponse 202 : `{ "ok": true, "accepted": 1, "telemetryMin": 15 }`.

| Code | Conduite de l'application |
| --- | --- |
| `401` | Jeton révoqué ou propriétaire désactivé : effacer le jeton, proposer un nouvel appairage. |
| `403 disabled` | Instance désactivée : garder le jeton, réessayer plus tard. |
| `429` | Ralentir. |

## Messages vers le téléphone
`GET /device/stream` (même jeton) : flux `text/event-stream` gardé ouvert, un seul par appareil (le nouveau ferme l'ancien). Commentaire `: ping` toutes les 50 s ; sans rien recevoir pendant 2 min 30, l'application se reconnecte (délai croissant de 5 s à 5 min).

Chaque message a la forme `event: <kind>` puis `data: {"id","kind","createdAt",…}` :

| `kind` | Données | Expiration |
| --- | --- | --- |
| `ring` | | 2 min |
| `locate` | | 2 min |
| `message` | `text` (500 max) | 7 jours |
| `alert` | `severity`, `type`, `moduleId` (jamais de charge utile) | 24 h |
| `update` | `version`, `size`, `sha256` (jamais d'adresse) | 24 h |
| `approval` | `moduleId`, `ref`, `token`, `expiresAt`, `title` et `body` (`{fr, en}`), `actions` | celle de la demande |

`approval` (application 0.6.0 et plus) : les boutons appellent `POST <serveur>/api/modules/<moduleId>/actions/<ref>` avec `{ "token", "action": "approve"|"reject" }`, sans jeton d'appareil. Le jeton vaut pour cette seule demande et une seule décision ; `404` = traitée, expirée ou refusée. L'application construit elle-même l'adresse sur le serveur appairé, à partir de `moduleId` et `ref` validés.

Après traitement : `POST /device/messages/<id>/ack`. Sans accusé, le message est renvoyé à la connexion suivante : l'application ignore les `id` déjà traités. La file est limitée à 100 messages par appareil.

Le flux est refusé (401/403) comme la télémétrie, et fermé par le serveur à la révocation, à la désactivation ou à la suppression de l'instance.

## Position, réseau et données
La réponse 201 de `/pair` et la réponse 202 de la télémétrie portent la politique du serveur :
`"policy": { "location": true, "network": true, "usage": true, "from": "", "to": "" }`.
Sans `policy` (ancien serveur), l'application n'envoie aucune de ces données : la validation refuserait le lot.

Champs facultatifs d'une mesure, envoyés seulement pour les catégories acceptées sur le téléphone ET par la politique :

| Champ | Contenu |
| --- | --- |
| `tz` | Décalage de l'heure locale en minutes (plage horaire). |
| `location` | `lat`, `lon`, `accuracy` (mètres). |
| `network` | `type` (`wifi`, `cellular`, `other`, `none`), `operator`, `generation`, `level` (0 à 4), `ssid`, `ip`. |
| `usage` | `since` (début du mois), `mobileBytes`, `wifiBytes`. |

`device.collect` `{ location, network, usage }` annonce ce qui est partagé ; `location: false` fait oublier la dernière position.
`from`/`to` (`HH:MM`, heure locale) limitent la position et le `ssid` ; le téléphone et le serveur l'appliquent tous deux.
Au message `locate`, l'application envoie aussitôt une mesure.


## Mise à jour de l'application
Au message `update`, l'application (0.4.0 et plus) refuse toute version non supérieure à la sienne, télécharge
`GET /device/apk` (même jeton) sur son serveur appairé, vérifie la taille et l'empreinte SHA-256, puis installe l'APK. Android
n'accepte que la même clé de signature. Une application plus ancienne accuse réception et ignore le message : le serveur ne le
lui envoie pas.

Le serveur prend la dernière release `android-vX.Y.Z` du dépôt OlogicOS (relue toutes les 6 h), vérifie l'empreinte publiée par
GitHub et garde l'APK en mémoire. Commande : `POST /instances/<id>/update` ; option `autoUpdate` : proposition au plus une fois
par jour et par version.

## Fichiers (application 0.5.0, module 0.5.0)
La console associe des stockages à un téléphone (`GET|PUT /instances/:id/shares`, propriétaire ou admin, rôle admin/opérateur). Corps du `PUT` : `{ "shares": [ { "ref", "folder"?, "access": "read"|"write" } ] }` (20 au plus). On ne peut ajouter ou élargir qu'un droit qu'on a soi-même.

Routes de l'appareil (même jeton) ; `share` est l'identifiant du partage, `path` un chemin relatif à son dossier :

| Route | Effet |
| --- | --- |
| `GET /device/files/shares` | `{ shares: [{ id, name, access }] }` |
| `GET /device/files?share=&path=` | `{ access, entries: [{ name, type: "file"\|"dir", size, modifiedAt }] }` |
| `GET /device/files/content?share=&path=` | Fichier en flux (`attachment`) |
| `POST /device/files/content?share=&path=&name=` | Corps `application/octet-stream` ; `path` = dossier ; 201 `{ name }` (« nom (2) » si le nom existe) |
| `POST /device/files/folder` | `{ share, path?, name }` ; 201 |

Erreurs : `{ "error": CODE }` : `401` (téléphone), `403 disabled|READ_ONLY`, `404 NOT_FOUND`, `400 INVALID_INPUT`, `409 EXISTS`.

Droit effectif = minimum(partage, droit actuel du propriétaire sur le stockage, modules qui lui sont autorisés), recalculé à chaque requête. Segments `..`, `.`, `\` et caractères de contrôle refusés ; aucun lien symbolique n'est traversé sous un dossier partagé. Pas de suppression, de renommage ni d'écrasement. Un transfert commencé avant une révocation se termine. Envois et téléchargements : événement `mobile-devices.file_transfer`.
