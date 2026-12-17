# Satellites (édition Enterprise)

Un **satellite** est un agent OlogicOS léger installé sur un site distant ou une machine dédiée. Il se connecte **en sortie** à la console maître (WebSocket, espace de noms Socket.io `/satellite`) : aucun port à ouvrir sur le site, un seul flux à autoriser vers le maître. Sans MongoDB ni interface web.

> **État : fonctionnalité complète (phases 1 à 5).** Registre, enrôlement, canal sécurisé, console, installation, exécution des jobs, des outils/ressources MCP et des routes HTTP d'une instance sur un satellite, file d'écritures disque et détection de dérive de version.

## Licence
Fonctionnalité `satellites`, **réservée à l'édition `enterprise`** : elle est ignorée dans toute clé d'un autre palier (`licensing/editions.js`, `ENTERPRISE_ONLY`). Hors Enterprise : `402 LICENSE_FEATURE_REQUIRED` à la création, à la régénération de jeton et à l'enrôlement. Un satellite déjà enrôlé qui se reconnecte n'est jamais coupé par une licence expirée.

## Déploiement
1. Console maître → *Paramètres système → Satellites → Ajouter un satellite*.
2. Copier la commande affichée (jeton d'enrôlement **à usage unique, affiché une seule fois**) et l'exécuter sur la machine cible :
   ```bash
   curl -fsSLO https://raw.githubusercontent.com/Ordi-Logic/OlogicOS/main/scripts/install.sh
   sudo bash install.sh --mode systemd --role satellite --master-url https://maitre.example.com --enroll-token olenr_… -y
   ```
   Modes : `systemd`, `pm2` ou `docker` (`docker-compose.satellite.yml`). Le script n'installe ni MongoDB ni l'interface, attend l'enrôlement, puis retire le jeton du `.env`.
3. Le satellite passe « En ligne ». Jeton perdu ou expiré : *Nouveau jeton*.

Variables du satellite : `OLOGICOS_ROLE=satellite`, `OLOGICOS_MASTER_URL`, `OLOGICOS_ENROLL_TOKEN` (première connexion seulement), `OLOGICOS_SATELLITE_INSECURE=1` (autorise `http://` hors réseau privé — déconseillé).

## Exécuter une instance sur un satellite
Modale d'instance → **Exécuter sur** (console maître ou satellite) ; champ `satelliteId` de l'instance (`PATCH /api/instances/:id`). Exige la fonctionnalité `satellites` (402 sinon), un satellite non révoqué et un module **délégable** : sans `permissions` (aucun service d'état global du cœur), non `singleton`, et sans `"satellite": {"supported": false}` dans son manifeste (`satellites/delegable.js`).

- **Planification** : le maître garde l'horloge, l'historique, le circuit breaker et les statistiques (aucun changement de comportement), mais n'exécute plus le handler : il envoie `runJob` au satellite, qui charge le même code de module avec ses connecteurs locaux et applique **ses propres** limites de concurrence (hôte, protocole, global — `OLOGICOS_SATELLITE_MAX_JOBS`, 12 par défaut). La tâche ne consomme aucun slot du maître.
- **Secrets** : l'instance déchiffrée est envoyée avec chaque exécution et ne vit qu'en mémoire sur le satellite (jamais écrite, jamais journalisée).
- **Base de données** : le satellite n'a pas de MongoDB. `ctx.db` est une base distante : chaque opération passe par la passerelle du maître (`satellites/db-gateway.js`), limitée aux collections `mod_<module>_*` des modules qu'il héberge et aux documents dont `instanceId` lui est assigné ; `$where`/`$function` refusés ; pas de modification ou suppression transversale ; lectures bornées (10 000 docs, 10 s). Les écritures de métriques restent groupées (2 s / 50 docs).
- **Outils MCP** : `/mcp`, le Co-Pilote, Pocket et `ctx.mcp` passent tous par `callTool` du maître, qui applique inchangés droits, validation, approbation, audit et masquage des secrets, puis délègue l'exécution du handler au satellite (`mcp/runtime.js` `invoke`, aussi pour les ressources MCP). Satellite hors ligne = erreur « satellite hors ligne » : jamais de repli sur le maître, où la cible n'est pas joignable.
- **Routes HTTP** (`/api/modules/<id>/instances/:id/…` et `POST /test-connection` avec `instanceId` dans le corps) : JWT, RBAC du cœur, rôle propre à la route et validation du corps sont appliqués **sur le maître** ; le relais est le tout dernier `preHandler` de la route (`module-loader/index.js`, crochet `onRoute`). Le satellite rejoue ensuite la requête sur les routes du même module (`inject`, serveur sans port) avec l'identité transmise par le maître (rôle réappliqué par `requireRole`). Corps JSON uniquement (415 sinon), réponse ≤ 6 Mo (téléchargements volumineux : 502), délai 60 s (504). Satellite hors ligne : 503 `SATELLITE_OFFLINE`. Limite connue : tester une configuration pour une instance **pas encore créée** s'exécute sur le maître (pas d'`instanceId` à relayer).
- **Événements** : relayés tels quels sur le bus du maître (journal, incident-center, automation…), après contrôle du type déclaré et de l'appartenance de l'instance.
- **Hors ligne** : la collecte est en pause (aucun échec compté, instance « inconnue ») et reprend à la reconnexion. Les **insertions** (métriques) qu'un lien coupé empêche d'envoyer sont mises de côté dans `${DATA_DIR}/spool/db.jsonl` (0600, 20 Mo, 24 h max, anciennes abandonnées d'abord) et rejouées dans l'ordre à la reconnexion ; un refus définitif du maître (instance retirée du satellite) supprime l'entrée. Les lectures et autres écritures échouent franchement. **Limite de conception** : la planification est pilotée par le maître ; un satellite isolé ne collecte donc pas de façon autonome (la file ne couvre que les écritures en vol au moment de la coupure).
- **Cycle de vie** : désactivation, suppression ou retour sur le maître préviennent le satellite, qui libère connexions et état (`onInstanceDisabled/Removed`). Un satellite qui porte encore des instances ne peut pas être supprimé (`409 SATELLITE_IN_USE`).

## Versions et mise à jour
Le satellite annonce sa version à chaque heartbeat ; la console affiche « Mise à jour requise » quand elle diffère de celle du maître (`outdated`). La mise à jour d'un satellite n'est **pas** automatique : le maître n'a pas la main sur le système de l'hôte distant (et l'updater cœur reste réservé au maître). Procédure : *Nouveau jeton* sur le satellite, puis relancer la commande de déploiement avec la version du maître (`--version vX.Y.Z`) après avoir arrêté l'ancienne installation ; la liaison au maître est conservée par nom et le jeton de session est remplacé à l'enrôlement.

## Manifeste
`"satellite": { "supported": false, "reason": "…" }` ferme explicitement un module aux satellites (schéma `module.schema.json`). Sans cette clé, un module est délégable s'il n'a aucune `permissions` et n'est pas `singleton`.

## Sécurité
- Jeton d'enrôlement `olenr_<id>.<secret>` → échangé contre un jeton de session `olsat_<id>.<secret>` stocké en `0600` dans `${DATA_DIR}/secrets/satellite.json`. Seuls des hash SHA-256 sont stockés côté maître, comparés en temps constant.
- Handshake : erreur générique `unauthorized` (aucun détail), 10 échecs/minute/IP. La passerelle utilisateur n'accepte jamais un jeton de satellite et inversement.
- `https://` obligatoire hors réseau privé (agent **et** script). Une révocation coupe la session immédiatement.
- Audit : `satellite.create|enroll_token|revoke|delete`, sans jamais de jeton. Événements : `core.satellite.online|offline`.

## API (admin)
`GET|POST /api/system/satellites`, `POST …/:id/enroll-token`, `POST …/:id/revoke`, `DELETE …/:id`. Code : `core/backend/src/satellites/` (maître) et `core/backend/src/satellite/` (agent).
