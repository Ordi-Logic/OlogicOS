# Module Immich (`modules-homelab/immich`)

Supervision et administration d'une photothèque [Immich](https://immich.app) : stockage, statistiques, files de jobs, albums, utilisateurs, bibliothèques externes.

## Instance
| Champ | Description |
|---|---|
| `baseUrl` | URL d'Immich, ex. `http://192.168.10.62:2283` (sans identifiants ; préfixe de chemin accepté) |
| `apiKey` | Clé API Immich (secret chiffré). Créez-la dans *Paramètres du compte → Clés API* ; une clé **administrateur** est nécessaire pour les statistiques, utilisateurs et bibliothèques |
| `ignoreSslErrors` | Accepte un certificat auto-signé (défaut : oui) |
| `pollingIntervalSec` | Intervalle de collecte (5–3600 s, défaut 30) |
| `storageAlertThreshold` | Seuil d'alerte d'occupation disque (%, défaut 90) |

## Interface
- **Widget** : photos, vidéos, barre de stockage, jobs actifs/en attente/en échec.
- **Workspace** : Vue d'ensemble (totaux, détail par utilisateur), Albums (création, suppression), Utilisateurs (création, suppression), Bibliothèques (analyse, suppression), Jobs (pause/reprise/lancement, vidage, purge des échecs).

## Alertes & événements
`immich.server.offline` (critique), `immich.storage.high` (avertissement), `immich.jobs.failed` (avertissement), plus `immich.server.recovered`, `immich.storage.recovered`, `immich.metrics`, `immich.action`.

## Outils MCP
- Lecture : `immich_get_status`, `_get_statistics`, `_list_jobs`, `_list_albums`, `_get_album`, `_search_assets`, `_list_users`, `_list_libraries`.
- Non destructifs : `immich_run_job` (start/pause/resume), `_create_album`, `_add_assets_to_album`, `_share_album`, `_scan_library`, `_update_user`.
- Destructifs (approbation humaine) : `immich_create_user` (mot de passe saisi sur la carte d'approbation), `immich_empty_job`, `_delete_album`, `_delete_assets` (corbeille ; `force` = définitif), `_delete_user`, `_delete_library`.

## Sécurité
Clé API en en-tête `x-api-key` uniquement, jamais journalisée ni renvoyée. Identifiants validés (UUID), noms de jobs en liste blanche, aucun chemin disque exposé. Mutations : rôle admin/operator, audit sans secret.
