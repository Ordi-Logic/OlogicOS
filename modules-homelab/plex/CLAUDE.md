# Module `plex` — spécificités

- **Modèle** : calqué sur `adguard-home` (client REST, collecte à tick fixe 5 s espacée par `pollingIntervalSec`, état mémoire + Mongo best-effort).
- **Authentification** : en-tête `X-Plex-Token` via `ctx.connectors.rest` (`auth.type: 'header'`). Le jeton n'apparaît jamais dans une URL, un log, un événement ni une réponse HTTP (masqué `********`).
- **Chemins Plex** : toujours relatifs (sans `/` initial) pour conserver un éventuel préfixe de `baseUrl`.
- **Jaquettes** : `GET /instances/:id/art?path=&w=&h=` renvoie du JSON `{ dataUrl }` (le JWT est en mémoire, `apiFetch` lit du texte, la CSP n'autorise que `img-src 'self' data:`). `path` ∈ `^/(library|photo)/…` sans `..`/`//`. Les avatars utilisateurs (plex.tv) ne sont volontairement pas relayés.
- **Mode de lecture** (`parse.js#playbackMode`) : pas de `TranscodeSession` → `directplay` ; vidéo `copy` (ou audio seul transcodé) → `directstream` ; vidéo `transcode` → `transcode-hw` si `transcodeHwFullPipeline`/`transcodeHwEncoding`/`transcodeHwDecoding` (ou `nvenc|vaapi|qsv|videotoolbox…` dans les titres/codecs), sinon `transcode-cpu`.
- **Bande passante** : somme de `Session.bandwidth` (kbit/s → Mbps) ; local/distant d'après `Player.local`.
- **Alertes** : `plex.server.offline` (2 échecs consécutifs de `GET /`), `plex.transcode.high_load` (≥ `transcodeAlertThreshold` transcodages vidéo), `plex.update.available` (une fois par version).
- **Actions** : `terminate`/`refresh` Plex sont des `GET` côté Plex, exposés en `POST` (rôle admin/operator). Le message `reason` n'est ni audité ni émis.
- **MCP** : `plex_terminate_session` est `destructive: true` (la clé `dangerous` n'existe pas dans le schéma) ; `instanceId` est injecté par le cœur.
- **Tests** : `modules-homelab/plex/test/plex.test.js` (faux PMS HTTP), `modules-homelab/plex/ui/plex.test.tsx`.
