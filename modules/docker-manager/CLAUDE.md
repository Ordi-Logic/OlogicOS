# docker-manager — spécificités du module

Supervision/administration d'hôtes Docker (1 instance = 1 hôte) via le **connecteur cœur `docker`** (`core/backend/src/connectors/docker.js`, dockerode). Le module n'importe jamais `dockerode`/`ssh2`.

## Connexion (`connectionType`)
- `ssh` : tunnel `docker system dial-stdio` sur un client ssh2 persistant ; **clé/mot de passe uniquement en mémoire** (aucun fichier temporaire, aucun agent SSH) ; épingler `sshHostKeySha256` (bouton « Récupérer l'empreinte » → `POST /host-key`).
- `local-socket` : `socketPath` en liste blanche (`/var/run/docker.sock`, `/run/docker.sock`, `/run/user/<uid>/docker.sock`, + env `DOCKER_SOCKET_ALLOWED`). Monter le socket dans le conteneur OlogicOS = accès root à l'hôte.
- `tcp-proxy` : `docker-socket-proxy` ou démon TLS (`tlsCa`/`tlsCert`/`tlsKey` en mémoire).

## Invariants
- Collecte : tick 5 s, cadence réelle = `pollingIntervalSec`. Injoignable = résultat `down` (alerte `host-offline` après 2 échecs consécutifs), jamais une exception. Alertes **sur transition** uniquement (`alerts.js`) : unhealthy, crash-loop (RestartCount +3 en 10 min ou `restarting` ×3), retours (`container-recovered`, `host-recovered`).
- Santé/RestartCount/stats : `inspect` + `stats` bornés (150 conteneurs, concurrence 6) ; l'échec d'un conteneur n'invalide jamais la collecte.
- Lecture d'inventaire : tout rôle authentifié. **Logs, inspect, flux live : `admin`/`operator`.** `?reveal=true` (valeurs d'env sensibles) : `admin` seulement, audité ; le masquage est fait **côté serveur** (`PASSWORD|PASSWD|SECRET|TOKEN|KEY|CREDENTIAL`, URL à identifiants).
- Mutations : `requireRole('admin','operator')` + `ctx.getInstance`, audit (`actions`, 30 j) + événement `container-action`. Suppression : saisie du nom exact (`confirm`). Prune : `dryRun` par défaut ; exécution = `dryRun:false` + `confirm:true`.
- Logs live : privés par session (`realtime:session` + `emitToUser`), 3 flux/socket max, 60 min max, fermés à la déconnexion ; aucune ligne de log dans les logs serveur.
- Événements nommés `docker-manager.*` ; outils MCP `docker_manager_*` ; `control_container` est `destructive`, les 4 autres `readOnly`. Le contenu des logs renvoyé en MCP est une donnée non fiable (`untrusted: true`). L'inspect MCP n'expose que les **clés** d'environnement non sensibles.

## Tests
`npm test` → `core/backend/src/docker-manager.test.js` (faux connecteur) et `connectors/docker.test.js` (dont un vrai serveur SSH ssh2 + dockerode). UI : `npm test -w @ologicos/frontend` (`ui/docker-manager.test.tsx`). Non validé contre un vrai démon Docker (aucun disponible en CI).
