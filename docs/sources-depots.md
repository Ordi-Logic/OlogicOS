# Sources de dépôts (GitHub / Gitea → modules de déploiement)

Les modules `github` et `gitea` prêtent la lecture de leurs dépôts aux modules de déploiement, sans import entre modules et sans que le jeton quitte le fournisseur.

## Pont du cœur
`core/backend/src/module-loader/git-federation.js`, permissions `git:provide` et `git:consume` (détail : `.claude/rules/module-permissions.md`). Une source est désignée par `<module>:<instanceId>`.

| Règle | Détail |
| :--- | :--- |
| Liaison | `canAccessModule` sur le fournisseur et `canSee` sur l'instance ; invisible = 404. Instance activée et sur le maître. |
| Redéploiement | Usage système (`principal = null`) d'une liaison déjà enregistrée : qui gère la cible peut redéployer. |
| Entrées | Dépôt, référence, SHA et chemin validés par le cœur avant le fournisseur ; le fournisseur borne au propriétaire et à la liste de dépôts de l'instance. |
| Limites | Fichier 1 Mio, archive 100 Mio. Erreurs en codes `repo_*`, sans détail distant. |
| Satellites | Indisponible (`repo_unavailable_on_satellite`) ; les modules restent délégables. |

## Consommateurs

| Module | Ce qui est pris | Redéploiement |
| :--- | :--- | :--- |
| `nodejs-pm2` | archive du projet | nouvelle version si le commit a changé |
| `docker-manager` | fichier Compose seul | relit le fichier, variables conservées |
| `web-server` | archive (ou sous-dossier), copiée dans la source du site | recopie, rien n'est supprimé |
| `kubernetes` | un manifeste YAML | simulation puis application |

La référence `@release` suit la dernière release publiée (hors brouillons et préversions) : le cœur la traduit en tag puis en SHA (`repo_no_release` s'il n'y en a pas). Seul `nodejs-pm2` la propose dans son interface.

Mise à jour manuelle uniquement : aucune surveillance des dépôts.

## Brancher un nouveau module
1. Déclarer `git:consume` (et `minCoreVersion` ≥ 0.51.0) : `ctx.repositories` et les routes `git/sources|repos|branches|releases` sont fournis.
2. Interface : `<RepoPicker moduleId="…" />` de `@ologicos/sdk`.
3. Transmettre `req.currentUser` ou le `principal` MCP à la liaison ; `null` seulement pour relire une liaison enregistrée.
