# Module `immich` — spécificités

- **Modèle** : calqué sur `jellyfin` (client REST, collecte à tick fixe 5 s espacée par `pollingIntervalSec`, état mémoire + Mongo best-effort). Cible : API Immich v1.1xx+/v2 (préfixe `api/`).
- **Authentification** : clé API Immich en en-tête `x-api-key` via `ctx.connectors.rest` (`auth.type: 'header'`). Jamais dans une URL, un log, un événement ni une réponse HTTP (masquée `********`). `server/statistics`, `admin/users` exigent une clé administrateur ; sans elle la section est « indisponible » (snapshot `degraded`), pas une panne.
- **Chemins** : toujours relatifs (sans `/` initial). Tout identifiant placé dans un chemin est un UUID validé puis encodé (`validate.js`) ; noms/commandes de jobs en liste blanche.
- **Normalisation** (`parse.js`) : aucun `originalPath`, chemin disque ni jeton ne remonte (HTTP, MCP, événements).
- **Détection de panne** : 2 échecs consécutifs de `GET api/server/about` ⇒ `down` + `immich.server.offline` ; `recovered` au retour.
- **Alertes** : `immich.storage.high` (≥ `storageAlertThreshold`, défaut 90 %) + `storage.recovered`, `immich.jobs.failed` (au moins un job en échec, sur transition). Le bus `immich.metrics` ne porte ni utilisateur ni nom de fichier.
- **Actions** : `POST/PUT/PATCH/DELETE` réservées à admin/operator, auditées sans texte libre ni mot de passe. Suppression d'assets : corbeille par défaut, `force` doit être explicite.
- **MCP** : `run_job` n'accepte que `start|pause|resume` ; `empty_job` (`empty|clear-failed`) est `destructive: true`, comme `delete_*`. `create_user` (`destructive: true`, exigé par `approvalSecrets`) : mot de passe saisi par l'humain, lié à `email`/`name`.
- **Tests** : `modules-homelab/immich/test/immich.test.js` (faux serveur HTTP), `modules-homelab/immich/ui/immich.test.tsx`.
