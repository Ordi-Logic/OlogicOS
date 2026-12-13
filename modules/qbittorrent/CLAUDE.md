# Module `qbittorrent` — spécificités

- **Modèle** : calqué sur `plex` (client REST via `ctx.connectors.rest`, collecte à tick fixe 5 s espacée par `pollingIntervalSec`, état mémoire + Mongo best-effort, audit `qbittorrent.action`).
- **Session `SID`** (`backend/client.js`) : `POST api/v2/auth/login` en form-urlencoded avec `Referer`/`Origin` = cible (CSRF qBittorrent). Succès = HTTP 200 **et** corps `Ok.` (`Fails.` = `AUTH`, HTTP 403 au login = `BANNED`). Le cookie est mis en cache mémoire (clé = hash cible+compte+mot de passe, single-flight). Le connecteur REST ne renouvelle que sur 401 alors que qBittorrent répond **403** : le client relance donc lui-même **un seul** login puis un réessai. Mot de passe et SID ne sortent jamais (logs, erreurs, événements, réponses).
- **Chemins** relatifs sans `/` initial (préfixe de `baseUrl` conservé) ; aucun paramètre utilisateur n'est interpolé dans un chemin.
- **Écritures** : `application/x-www-form-urlencoded` (`formBody`, hashes joints par `|`). Ajout avec fichiers : l'UI envoie les `.torrent` en base64 JSON (≤ 5 × 1 Mio, magic bencode `d`) et le backend construit le `multipart/form-data` (`multipartBody`) — le cœur n'a pas de plugin multipart. `bodyLimit` de la route d'ajout : 3 Mio.
- **Compat. qBittorrent ≥ 5 (WebAPI ≥ 2.11)** : `pause`/`resume` deviennent `stop`/`start` (détectés via `app/webapiVersion`, cache 1 h) ; `paused` et `stopped` sont tous deux envoyés à `torrents/add`.
- **Pairs** : l'endpoint réel est `sync/torrentPeers` (il n'existe pas de `torrents/peers`).
- **Trackers** : seule l'origine de l'URL est exposée (les trackers privés embarquent un passkey dans le chemin).
- **Collecte** : `sync/maindata` incrémental (`rid`, fusion dans `parse.js#applyMaindata`), instantané complet toutes les 10 min ou après erreur. `down` après 2 échecs (résultat, pas exception). `status` = `degraded` si le réseau est `firewalled`/`disconnected`.
- **Alertes** : `torrent.completed` (transition DL → UP/pausedUP avec `progress ≥ 1` et `completion_on` récent ; la 1ʳᵉ collecte est une ligne de base), `connection.disconnected/recovered`, `disk.low_space/recovered` (seuil `lowDiskThresholdGb`, hystérésis +10 %), `server.offline/recovered`. Aucun secret dans les payloads ; `qbittorrent.metrics` n'embarque aucun nom de torrent.
- **Turtle** : l'endpoint qBittorrent est une bascule pure ; `setAltSpeed` lit `transfer/speedLimitsMode` et ne bascule que si l'état voulu diffère (idempotent, évite les doubles clics / courses widget-MCP).
- **Suppression** : `deleteFiles` booléen **explicite** obligatoire, `deleteFiles: true` exige `confirm: true` (route et MCP), jamais `hashes: 'all'`. L'UI exige la saisie du mot-clé traduit (`delete.keyword`).
- **URLs d'ajout** : `magnet:` (btih/btmh) ou `http(s)://` sans identifiants ; localhost, boucle locale et liens locaux refusés (qBittorrent télécharge l'URL côté serveur : SSRF).
- **Erreurs HTTP** : jamais 401 vers le navigateur (lu comme session OlogicOS expirée) ; mauvais identifiants qBittorrent → 502 `AUTH`.
- **MCP** : `qbittorrent_control_torrents` est `destructive: true` (la clé `dangerous` n'existe pas dans le schéma) ; `instanceId` est injecté par le cœur.
- **Mongo** (`mod_qbittorrent_*`) : `samples` (débits, purge > 7 j), `state` (dernier snapshot ; sans `torrents` au-delà de 2000), `actions` (audit, purge > 30 j).
- **Tests** : `core/backend/src/qbittorrent.test.js` (faux qBittorrent HTTP), `modules/qbittorrent/ui/qbittorrent.test.tsx`. Non testé contre un vrai qBittorrent.
