# cloudflare

Calqué sur `voip-ms` (API cloud à cible fixe, file sérielle par instance, état mémoire + Mongo best-effort, audit). 1 instance = 1 compte/jeton.

- **Cible fixe** `https://api.cloudflare.com/client/v4/` (`client.js#API_BASE`, non configurable : pas de SSRF).
- **Auth** : jeton Bearer `apiToken` (secret ; slot coffre `api`, type `api_token`), portée limitée. `accountId` (32 hex, facultatif) active tunnels, audit, vérification du jeton de compte.
- **Erreurs** : `client.js#mapError` ne retient que des codes bornés (`AUTH`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMIT`, `duplicate_record`, `cf_<code>`, `http_5xx`), jamais le texte distant. Espacement 120 ms entre appels (limite 1 200 req/5 min).
- **Validation avant appel** (`dns.js#buildBody`) : TTL `1` ou 60–86400 ; proxy seulement A/AAAA/CNAME (TTL forcé à 1) ; SRV/CAA en `data` (format à vérifier sur un compte réel) ; doublon identique refusé (409). Sorties en listes blanches de champs.
- **Import BIND** : pas de dry-run API ; `previewBind` local, `apply: true` envoie le multipart. `cloudflare_import_dns_records` `destructive: true`.
- **DDNS** (`ddns.js`) : IP lue sur `cdn-cgi/trace` (aucune donnée envoyée à un tiers) ; met à jour seulement les A/AAAA existants qui diffèrent, ne crée jamais ; sur satellite = IP du site. `ddns.failed` émis une fois par enregistrement jusqu'au rétablissement.
- **Écritures** (`actions.js`) : verrou par instance, audit `actions` (90 j) + événements `cloudflare.action` (persisté, jamais de secret ni de contenu TXT) et `record-changed`. Insertions groupées (tampon 2 s) : les tests vérifient l'événement, pas la base.
- **Routes** : `/instances/:id/…` ; `test-connection` admin (réutilise le jeton stocké si champ vide/masqué).
- **Collecte** : tick 30 s, espacement `pollingIntervalSec` (60–3600) ; zones (25 max), jeton (`cloudflare.token.expiring` à 7 j), tunnels, DDNS ; injoignable = `down`.
- **MCP** : `create_dns_record` `destructive: false` ; modification/suppression/import/purge/réglage/DDNS `destructive: true`.
- **Tests** : `modules-homelab/cloudflare/test/cloudflare.test.js`, `modules-homelab/cloudflare/ui/cloudflare.test.tsx`.
