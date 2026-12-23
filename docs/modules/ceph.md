# Module Ceph (édition entreprise)

Supervision et administration d'un cluster Ceph via l'**API REST du Manager** (module `dashboard` de ceph-mgr). Une instance = un cluster.

## Prérequis côté Ceph
```
ceph mgr module enable dashboard
ceph dashboard ac-user-create <utilisateur> -i <fichier_mdp> read-only   # supervision seule
# rôles plus larges (osd-manager, pool-manager, block-manager, rgw-manager, cephfs-manager, cluster-manager…) pour les actions
```
Le Manager actif écoute en HTTPS (8443 par défaut). Utiliser un compte au **moindre privilège** : le rôle du compte borne ce que le module peut faire, en plus du `readOnlyMode`.

## Configuration d'instance
| Champ | Rôle |
| --- | --- |
| `host`, `port` | Manager actif (8443) |
| `username`, `password` | Compte du dashboard (mot de passe chiffré AES-256-GCM, jamais renvoyé) |
| `ignoreSslErrors`, `caCert` | TLS vérifié par défaut ; CA PEM optionnelle |
| `readOnlyMode` | `true` par défaut : toute modification est refusée |
| `pollingIntervalSec`, `capacityWarnPct` | Collecte (≥ 10 s) et seuil de capacité |

## Fonctions
- **Supervision** (job `collectMetrics`) : HEALTH et checks, OSD up/in, quorum MON, PG, capacité, débit/IOPS. Statut `ok` / `degraded` (WARN) / `down` (ERR ou injoignable).
- **Événements** (sur transition) : `ceph.down`, `recovered`, `health_changed`, `osd_down`, `osd_up`, `capacity_high` ; audit `ceph.action` (persistant). Alertes déclarées pour `down`, `health_changed`, `osd_down`, `capacity_high`.
- **Interface** : Vue d'ensemble, OSD, Pools, RBD, CephFS, RGW, Démons, Flags, Clés cephx (opérateurs).
- **Actions** (admin/opérateur, `readOnlyMode=false`) : OSD in/out/down/reweight/scrub, flags, pools (créer/modifier/supprimer), snapshots RBD (créer/supprimer/restaurer), suppression d'image RBD, éviction de client CephFS, utilisateurs/buckets RGW, entités cephx, démons cephadm (start/stop/restart/redeploy).
- **MCP** : 32 outils `ceph_*` (15 lecture, le reste qualifié `destructive`). Les suppressions exigent `confirm` = nom exact.

## Sécurité
Aucune clé cephx ni clé S3 n'est renvoyée ; erreurs réduites à des codes ; entrées validées par liste blanche ; chemins d'URL encodés.

## Limites v1
Pas de création d'images RBD ni de clés cephx, pas de quotas RGW ni de sous-volumes CephFS en écriture. Non éprouvé sur un cluster réel : couvert par des tests avec faux connecteur `rest` (`modules-enterprise/ceph/test/ceph.test.js`) ; les chemins d'API suivent la documentation du dashboard et doivent être validés contre votre version de Ceph.
