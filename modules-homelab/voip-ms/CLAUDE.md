# voip-ms

Calqué sur `plex` (REST, tick 30 s espacé par `pollingIntervalSec`, état mémoire + Mongo best-effort, audit). Cible fixe `https://voip.ms/api/v1/rest.php` (pas de SSRF).

- **API** : HTTP 200 même en erreur ; le résultat est le JSON `status` → `client.js#mapStatus` (`AUTH`, `ip_not_enabled`, `api_disabled`, `invalid_request`, `api_<status>`). `no_sms`/`no_cdr`/`no_did` = liste vide. Jamais de texte distant brut.
- **GET uniquement** (un POST renvoie HTTP 500) : `api_username`/`api_password` en query ; le connecteur ne journalise pas les URL. File sérielle, 500 ms entre appels.
- **Whitelist IP** : `POST /test-connection` (admin) → `ip_not_enabled` + IP sortante (via `api.ipify.org`, seulement à l'échec). Mot de passe stocké réutilisé seulement si `apiUsername` inchangé.
- **Noms imposés** : outils `voip_ms_*`, événements `voip-ms.*` (sinon manifeste invalide). `voip_ms_send_sms` `destructive: true`.
- **SMS** : `getSMS` en heure de New York → UTC (`sms.js#easternToDate`) ; upsert idempotent `$setOnInsert` sur `(instanceId, id)` ; le 1ᵉʳ import n'émet pas `sms.received` ; événement avec texte ≤ 160 car. mais `persist: false`. Le corps des SMS n'est jamais audité.
- **Collection `messages` non déclarée au manifeste** (TTL 7 j par défaut) : index via `store.js#ensureIndexes`. `calls`/`actions` : TTL 90 j.
- **Envoi** : 160 car. GSM-7 / 70 UCS-2 ; ≤ 1600 car. ; lot ≤ 50 destinataires dédupliqués ; erreur `AUTH`/IP/réseau abandonne le lot.
- **Webhook** (`publicRoutes` `/webhook/:instanceId/sms`) : `webhookToken` (secret, `?token=` ou `X-Webhook-Token`, `timingSafeEqual`), 404 uniforme sinon ; le contenu de l'appel est ignoré (déclenche seulement `getSMS`, coalescé 3 s).
- **DID** : `setDIDRouting` `type:valeur` en liste blanche (`account|fwd|vm|ivr|queue|sys`) ; format de `routing` à vérifier sur un compte réel.
- **Messagerie vocale** : base64 ≤ 7 Mo → `Blob` côté UI (JWT en mémoire) ; CSP `media-src 'self' blob:`.
- **Données** : `collect.js#parseSubAccount` en liste blanche (le mot de passe SIP ne sort jamais).
- **Tests** : `modules-homelab/voip-ms/test/voip-ms.test.js`, `modules-homelab/voip-ms/ui/voipms.test.tsx`.
