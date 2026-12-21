# Module `file-manager` (Gestionnaire de fichiers) — spécificités

- **Rôle** : UI, routes, transferts et outils MCP au-dessus de `ctx.storage` (permission `storage:access`). **Aucun protocole ici** : les pilotes vivent dans `core/backend/src/storage/drivers/`. Ne jamais brancher un comportement sur le type de stockage côté backend du module.
- **Un stockage ajouté = une instance** ; le manifeste les déclare comme sources via `federation.files`. Pas de job, pas de driver ajouté au hub d'intégrations.
- **Droits** : appliqués par le cœur dans `ctx.storage.open/list`. Les routes passent `{ role }`, les outils MCP passent **toujours** `{ role, ai: true }` (`backend/mcp.js`).
- **Nouveau type** : manifeste (options de `transport` + champs), `TRANSPORTS` dans `ui/Settings.tsx`, locales `types.*` / `module.fields.*` / `settings.hints.*`. Un champ qui désigne la cible porte `target: true` **et** figure dans `TARGETS` de `backend/routes.js` (un secret stocké n'est pas réutilisé vers une autre cible lors d'un test de connexion).
- **Licence** : `instanceConfig.featureGates` (SFTP, S3 et Google Drive → `integrations-pro`) ; les autres types sont Community.
- **Téléchargement** : ticket à usage unique, 60 s, seule route publique. **Téléversement** : corps en flux, ne pas le mettre en mémoire.
- **Transferts** (`backend/transfers.js`) : en arrière-plan, propriété d'un utilisateur, historique dans `ctx.db`. L'IA ne suit pas le transfert d'un utilisateur.
- **Tests** : `npm test -w @ologicos/module-file-manager`, pilotes dans `core/backend/src/storage/*.test.js`, parcours UI + droits IA dans `core/frontend/e2e/file-manager.spec.ts`. FTP, WebDAV et NFS sont testés contre des serveurs en mémoire, SMB contre un faux `smbclient` : à valider sur de vrais serveurs lors d'un changement de pilote.
- Doc utilisateur et développeur : `docs/gestionnaire-fichiers.md`.
- **Satellite** : une instance assignée à un satellite est servie par un pilote distant du cœur (`storage/remote-driver.js`) ; le code du module (routes, transferts, MCP) s'exécute toujours sur le maître et n'a rien à savoir de l'emplacement. Pas de `gridfs` sur satellite (`UNSUPPORTED`). Détails : `docs/satellites.md`.
