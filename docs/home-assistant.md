# Module Home Assistant — mises à jour, sauvegardes et système

## Mises à jour
Le module suit toutes les entités `update.*` de Home Assistant (Core, OS, Supervisor, add-ons, HACS, appareils) par la session WebSocket existante : pas d'API Supervisor, pas de polling.

- **Docker** : seuls Core et HACS exposent des entités `update.*`. **HAOS / Supervised** : OS, Supervisor et add-ons s'ajoutent.
- **Alerte** : `home-assistant.update.available` (`info`, stockée) une fois par version proposée ; règle d'alerte activée par défaut. `update.installed` et `update.failed` (`warning`) marquent la fin d'une installation.
- **UI** : onglet « Mises à jour » (badge du nombre), pastille dans le widget ; installation avec case « sauvegarde avant » (cochée par défaut si l'entité la supporte) ; bouton « Ignorer ».
- **Droits** : lecture pour tous ; installer / ignorer / sauvegarder / redémarrer / automations : `admin` ou `operator`.

## Système
Onglet « Système » : vérification de configuration, redémarrage (refusé si la configuration est invalide), sauvegardes (liste, création), automations (activer, désactiver, déclencher) et scripts (exécuter). Les sauvegardes dépendent de la version de Home Assistant (erreur `UNSUPPORTED` sinon).

## Outils MCP (Copilot)
| Outil | Type |
| :--- | :--- |
| `home_assistant_list_updates`, `_list_backups`, `_check_config`, `_list_automations` | `readOnly` |
| `home_assistant_skip_update`, `_create_backup` | `destructive: false` |
| `home_assistant_install_update`, `_restart`, `_set_automation` | `destructive: true` (validation humaine) |

Recettes Copilot : `check-updates`, `update-safely` (config → sauvegarde → installation → vérification), `ha-health`.
