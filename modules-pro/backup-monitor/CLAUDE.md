# backup-monitor — Sauvegardes & Intégrité

Supervision multi-source des sauvegardes (PBS, PVE vzdump, TrueNAS réplication/CloudSync, ingestion webhook). Respecte la constitution racine (`/CLAUDE.md`).

## Architecture
- `collectors.js` (pur) : PBS / PVE / TrueNAS → modèle unique `asset` / `job` / `datastore`. `rpo.js` (pur) : `classify()` → `healthy|warning|stale|failed` (priorité failed > stale > warning > healthy). `collect.js` : récupération, `buildSnapshot`, `diffEvents` (aucun événement au 1er passage), persistance.
- `client.js` : seul point d'accès réseau (`ctx.connectors.rest`). PBS : `Authorization: PBSAPIToken=<id>:<secret>` ; PVE : `PVEAPIToken=<id>=<secret>` ; TrueNAS : Bearer. URL reconstruite à chaque appel.
- `ingest.js` + route publique `POST /ingest/:instanceId` (`publicRoutes`) : Bearer = `apiTokenSecret`, comparaison en temps constant, 404 uniforme. Le jeton est généré côté `Settings.tsx` (affiché une seule fois) puis chiffré par le cœur.
- `actions.js` : verify / GC PBS, déclenchement PVE (pas d'endpoint « run now » : relance `vzdump` avec les paramètres du job, par nœud) et TrueNAS. Partagé routes HTTP + MCP.

## Données (préfixe `mod_backup_monitor_`)
`jobs` (TTL 90 j), `snapshots` (série capacité, TTL 30 j), `actions` (audit, TTL 90 j), et sans TTL : `state` (dernier snapshot), `assets` (**uniquement** `webhook-push` : la base fait foi). Ne pas déclarer ces dernières dans `collections` (TTL par défaut 7 j du cœur).

## Invariants propres au module
- Dédup PBS = `gc-status.index-data-bytes / disk-bytes` (calculée, `null` sans GC). Taille « réelle » par actif non exposée par PBS.
- Un snapshot PBS dont la vérification a échoué n'est **pas** un point sain. UPID PBS : `\x2f` / `\x3a` autorisés (regex `UPID`).
- Aucun message d'erreur distant ni `errorMessage` dans les événements, logs ou réponses : codes seulement. Le texte d'erreur d'un job n'existe que dans `jobs` et l'UI.
- Outils MCP : toujours par instance (le cœur impose `instanceId`) ; `backup_monitor_trigger_verification` est `destructive`.
- Événements : `backup-monitor.{job-failed,sla-stale,sla-recovered,datastore-high-usage,datastore-recovered,ingest,down,recovered,action,metrics}` ; seuil d'usage 85 % (hystérésis −3), critique ≥ 95 %.

## Tests
`modules-pro/backup-monitor/test/backup-monitor.test.js` (`npm test -w @ologicos/backend`), `ui/backup.test.tsx` (Vitest).
