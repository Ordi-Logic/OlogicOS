# Cluster : placement d'une instance sur plusieurs nœuds (Enterprise)

Une instance peut être placée sur **plusieurs nœuds** (console maître et/ou satellites). Fonctionnalité de licence `cluster`
(édition `enterprise`, en plus de `satellites`). Une instance compte **une seule fois** dans le quota.

## Modes
| Mode | Comportement |
|---|---|
| `single` | Un seul nœud (comportement historique, champ `satelliteId`). |
| `failover` | **Un seul nœud actif** ; si le nœud actif reste hors ligne plus de `graceSeconds` (défaut 30 s), le nœud suivant en ligne (ordre de la liste = priorité) est promu. `failback: true` : retour au nœud prioritaire une fois celui-ci stable en ligne pendant `graceSeconds`. |
| `replicated` | L'instance s'exécute **en même temps sur tous les nœuds en ligne**. La répartition de charge se fait **hors OlogicOS** (DNS round-robin, HAProxy, keepalived…). |

Un module déclare les modes qu'il accepte : `"satellite": { "placement": { "modes": ["failover", "replicated"] } }` (`single` est toujours permis). Sans cette clé, un module reste mono-nœud. Aujourd'hui : `web-server`, `smb-server`, `nfs-server` et `file-manager`.

## Modèle de données
`placement: { mode, nodes: [string|null], failback, graceSeconds }` — `null` = console maître, sinon id de satellite. Le champ historique `satelliteId` reste le **nœud actif / de référence** (failover : nœud actif courant ; réplication : premier nœud en ligne, cible des relais HTTP/MCP de contrôle). Une instance sans `placement` est lue comme `single` sur `satelliteId` : aucune migration.
`placementState` (réplication) : dernier résultat du job par nœud (`master` ou id de satellite).

## Qui décide ?
Le **maître est le coordinateur** (`core/backend/src/cluster/coordinator.js`) : balayage toutes les 5 s, décision idempotente. Le nœud quitté, maître compris, est libéré (`onInstanceRemoved`) lors de la promotion. Un satellite hors ligne ne reçoit pas cet ordre : à sa reconnexion, il annonce les instances qu'il tient et libère celles qui ne sont plus les siennes (déplacées, désactivées ou supprimées). **Limite** : tant qu'il reste coupé du maître, il continue de servir ; en `failover`, deux nœuds peuvent donc être actifs pendant une coupure réseau (pas de fencing). Ne pas y exposer un stockage qui ne supporte pas deux écrivains. Si le maître tombe, les nœuds déjà actifs continuent de servir ; les basculements reprennent dès qu'un [maître secondaire](maitre-secondaire.md) est actif (aucun sans maître secondaire). Après tout démarrage ou prise de relais, le maître attend 60 s avant de décider, le temps que les satellites se reconnectent. Événements : `core.cluster.failover` (warning), `core.cluster.degraded`, `core.cluster.recovered` (journal + incident-center).

## Exécution
- Réplication : le scheduler envoie `runJob` à chaque nœud en ligne ; chaque nœud reçoit l'instance avec **son** identifiant de nœud dans `satelliteId` (le code des modules ne change pas). Statut de l'instance : `ok` si tous les nœuds répondent, `degraded` si au moins un nœud est hors ligne ou en échec, `down` si aucun ne répond (le circuit breaker agrège les nœuds). Aucun nœud en ligne : pause, sans échec compté.
- `db-gateway`, `hosting`, `fanout`, fédération : une instance appartient à tous les nœuds qui l'exécutent.
- Suppression d'un satellite : refusée (`SATELLITE_IN_USE`) tant qu'il figure dans un placement.

## Stockage : « le nœud est responsable de sa connexion »
La disponibilité d'une source de fichiers sur plusieurs nœuds se déclare **dans l'instance `file-manager`** : son `placement.nodes` = nœuds depuis lesquels la source est accessible (« Disponible sur les nœuds »). Chaque nœud ouvre lui-même la connexion au backend (SFTP, SMB, NFS, S3, WebDAV, disque local) ; les identifiants déchiffrés ne vont qu'aux nœuds listés.
- Un `smb-server` (ou `nfs-server`, champ `exports`) déclare ses sources dans une liste de dossiers (`mounts`, champ `storageSources`) : la même règle s'applique à **chaque** source de la liste.
- Un `web-server` garde **un seul** champ `source`. Champ de manifeste `storageSource: true` : en placement multi-nœuds, le cœur exige `nœuds(web-server) ⊆ nœuds(source)` (`400 SOURCE_NOT_ON_NODES`), et refuse de retirer à une source un nœud encore utilisé (`409 SOURCE_IN_USE_ON_NODES`). Mono-nœud : inchangé.
- Le maître lit une source locale **localement** (jamais de relais vers le satellite de référence) ; un satellite la lit via son agent (`satellite/storage-local.js`).
- **Disque local** sur plusieurs nœuds : le contenu n'est pas synchronisé par OlogicOS (avertissement dans l'UI). Préférer un stockage réseau partagé ou une synchronisation externe.

## Répartition de charge externe
Avec le module Traefik, il suffit d'exposer l'instance répliquée : un serveur par nœud, avec session collante et contrôle de santé (`docs/modules/traefik.md`). Pour un autre répartiteur :

`GET /api/modules/web-server/instances/:id/endpoints` : par nœud, ports, adresse d'écoute, nœud actif (failover) et dernier état. Les statistiques et journaux d'accès portent le champ `node` ; la vue de statistiques agrège les nœuds.

## API, MCP, UI
- `PATCH /api/instances/:id` `{ placement }` (et `POST /api/instances`) ; `satelliteId` seul reste accepté. Codes : `PLACEMENT_INVALID`, `PLACEMENT_MODE_UNSUPPORTED`, `PLACEMENT_NODES_INVALID`, `PLACEMENT_NODES_DUPLICATE`, `SATELLITE_NOT_FOUND`, `402 LICENSE_FEATURE_REQUIRED` (`cluster`).
- `GET /api/system/cluster` (admin) : instances en placement multi-nœuds, nœud actif, état en ligne par nœud.
- MCP : `core_get_cluster_status` (`readOnly`), `core_set_instance_placement` (`destructive: true`, admin) ; `ologicos_list_instances` expose `placement`.
- UI : modale d'instance → bloc « Placement (cluster) » (mode, nœuds ordonnés, failback, délai) ; pastille de placement dans la liste. À la création, seul « Exécuter sur » (un nœud) est proposé : le placement multi-nœuds s'applique à l'instance enregistrée.

## Limites
Pas de répartiteur intégré au cœur (voir Traefik) ; les nœuds n'élisent pas de chef entre eux (la continuité du maître passe par un maître secondaire) ; seules les lectures pourraient basculer sur un réplica (les relais de contrôle visent le nœud de référence, hors ligne = `SATELLITE_OFFLINE`) ; aucune réplication de données entre nœuds (statistiques écrites par nœud).
