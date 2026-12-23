# Module `jellyfin` — spécificités

- **Modèle** : calqué sur `plex` (client REST, collecte à tick fixe 5 s espacée par `pollingIntervalSec`, état mémoire + Mongo best-effort).
- **Authentification** : en-tête `X-Emby-Token` via `ctx.connectors.rest` (`auth.type: 'header'`). La clé API n'apparaît jamais dans une URL, un log, un événement ni une réponse HTTP (masquée `********`). Droits administrateur Jellyfin requis (`/System/Info`, `/ScheduledTasks`).
- **Chemins** : toujours relatifs (sans `/` initial) pour conserver un éventuel préfixe de `baseUrl`. Tout identifiant placé dans un chemin est validé (`validate.js` : `sessionId`, `guid`) puis encodé.
- **Jaquettes** : `GET /instances/:id/items/:itemId/image?w=&h=` renvoie du JSON `{ dataUrl }` (JWT en mémoire + CSP `img-src 'self' data:` ⇒ pas de `<img src>` vers l'API). `itemId` = GUID 32 hex. Épisode → image de la série (`SeriesId`), piste → album (`AlbumId`), exposé comme `artId`.
- **Ticks** : 10 000 ticks = 1 ms (`parse.js#ticksToMs`) ; `progressPct = PositionTicks / RunTimeTicks`, borné [0,100].
- **Mode de lecture** (`parse.js#playbackMode`) d'après `PlayState.PlayMethod` : `DirectPlay` → `directplay` ; `DirectStream` ou `Transcode` avec `TranscodingInfo.IsVideoDirect` → `directstream` ; `Transcode` → `transcode-hw` si `HardwareAccelerationType` non vide/≠ `none` (affiché `TRANSCODE HW (VAAPI…)`), sinon `transcode-cpu`.
- **Débit** : `TranscodingInfo.Bitrate` (bit/s → Mbps), repli `MediaSources[0].Bitrate` ; local/distant d'après `RemoteEndPoint` (RFC1918/loopback/lien-local). L'IP n'est jamais exposée par MCP.
- **Derniers ajouts / recherche** : `GET /Items` (tri `DateCreated`) et non `/Items/Latest`, qui exige un `userId` inexistant avec une clé API.
- **Mise à jour** : seul signal local `HasUpdateAvailable` (déprécié côté Jellyfin, souvent `false`) ; aucun appel sortant vers GitHub.
- **Alertes** : `jellyfin.server.offline` (2 échecs consécutifs de `GET /System/Info`) + `recovered`, `jellyfin.transcode.high_load` (≥ `transcodeAlertThreshold`) + `recovered`, `jellyfin.update.available` (une fois par version). Payload du bus `jellyfin.metrics` sans utilisateur ni titre.
- **Actions** : message / pause / reprise / arrêt / scan / tâche en `POST` (rôle admin/operator, audit sans texte libre). `ErrorMessage` des tâches n'est jamais remonté (peut contenir des chemins).
- **MCP** : `jellyfin_stop_session` est `destructive: true` (la clé `dangerous` n'existe pas dans le schéma) ; `instanceId` est injecté par le cœur.
- **Tests** : `modules-homelab/jellyfin/test/jellyfin.test.js` (faux serveur HTTP), `modules-homelab/jellyfin/ui/jellyfin.test.tsx`.
