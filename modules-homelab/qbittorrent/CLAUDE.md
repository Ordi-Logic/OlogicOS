# qbittorrent

Calqué sur `plex` (REST `ctx.connectors.rest`, tick 5 s espacé par `pollingIntervalSec`, état mémoire + Mongo best-effort, audit `qbittorrent.action`).

- **Session `SID`** (`client.js`) : login form-urlencoded avec `Referer`/`Origin` = cible (CSRF) ; succès = 200 ET corps `Ok.` (`Fails.` = `AUTH`, 403 = `BANNED`). Cookie en cache mémoire (single-flight). qBittorrent répond 403 (pas 401) : le client refait lui-même UN login + UN réessai. Mot de passe et SID ne sortent jamais.
- **Chemins** relatifs sans `/` initial ; aucun paramètre utilisateur interpolé dans un chemin.
- **Ajout** : `.torrent` en base64 JSON (≤ 5 × 1 Mio, magic bencode), `multipart` construit côté backend (`bodyLimit` 3 Mio).
- **Compat ≥ 5** (WebAPI ≥ 2.11) : `pause/resume` → `stop/start` (détection `app/webapiVersion`, cache 1 h). Pairs : `sync/torrentPeers`. Trackers : seule l'origine de l'URL est exposée (passkey).
- **Collecte** : `sync/maindata` incrémental (`parse.js#applyMaindata`), complet toutes les 10 min ou après erreur ; `down` après 2 échecs ; `degraded` si réseau `firewalled`/`disconnected`. Alertes sur transition ; `torrent.completed` : la 1ʳᵉ collecte est une ligne de base ; aucun nom de torrent dans `qbittorrent.metrics`.
- **Turtle** : `setAltSpeed` idempotent (bascule seulement si l'état diffère).
- **Suppression** : `deleteFiles` booléen explicite ; `true` exige `confirm: true` (route et MCP) ; jamais `hashes: 'all'`.
- **URLs d'ajout** : `magnet:` ou `http(s)://` sans identifiants ; localhost/boucle/liens locaux refusés (SSRF).
- **Erreurs HTTP** : jamais 401 vers le navigateur ; mauvais identifiants → 502 `AUTH`.
- **MCP** : `qbittorrent_control_torrents` `destructive: true`.
- **Mongo** : `samples` (7 j), `state` (sans `torrents` au-delà de 2000), `actions` (30 j).
- **Tests** : `modules-homelab/qbittorrent/test/qbittorrent.test.js` (faux serveur), `modules-homelab/qbittorrent/ui/qbittorrent.test.tsx`.
