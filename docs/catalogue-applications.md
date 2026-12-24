# Catalogue d'applications

Module `modules/app-catalog` : déploie des applications sur les machines déclarées et, si demandé, ajoute l'instance du module lié. Le format des recettes et leur exécution sont décrits dans [deploiement-instances.md](deploiement-instances.md).

## Origine des recettes
| Origine | Emplacement | Modifiable |
| :--- | :--- | :--- |
| Module | `deploy` du manifeste si le module est chargé, sinon la copie `backend/recipes/modules.json` | non, duplicable |
| Intégrée | `backend/recipes/builtin.json` | non, duplicable |
| Personnalisée | collection `mod_app_catalog_recipes` | administrateur |

`npm run catalog` régénère la copie des recettes de module à partir des quatre racines ; il n'y touche pas si une édition manque. `npm run catalog -- --check` et le test `catalog.test.js` signalent une copie périmée. Après une modification de recette dans un sous-module, relancer la commande et livrer la copie avec le cœur.

## Module non installé
L'application se déploie quand même. Aucune instance n'est créée, aucun quota de licence n'est consommé, et les mots de passe générés vont au coffre de l'utilisateur (entrée `username_password`). Coffre indisponible = refus avant toute action. Si le module est installé plus tard, l'instance s'ajoute à la main, comme pour un service existant.

Le droit sur le module lié (`allowedModules`) n'est exigé que pour créer l'instance.

## Droits
| Action | Rôle |
| :--- | :--- |
| Voir les applications publiées | tous |
| Déployer, suivre, nettoyer ses déploiements | admin, opérateur |
| Voir les brouillons, créer, modifier, supprimer, valider une recette ; voir tous les déploiements | admin |

Une recette s'exécute en root ou en administrateur : seul un administrateur l'écrit. La machine cible doit être visible par l'appelant (sinon 404). Un opérateur dont `allowedModules` n'inclut pas `app-catalog` ne voit pas le bouton « Déployer ».

## Recettes personnalisées
- États `draft` et `published`. Un brouillon peut être incomplet ; publier exige une recette valide, revérifiée au lancement.
- `rev` : enregistrer une recette modifiée entre-temps par quelqu'un d'autre est refusé (`RECIPE_CHANGED`, 409).
- Contrôles (`backend/recipe-check.js`) : variables inconnues, ports sans paramètre numérique, champs d'instance absents du module, champs obligatoires oubliés. Les identifiants de la machine (`{{ssh.password|privateKey|passphrase}}`) ne peuvent aller que vers un champ secret de l'instance ; un secret généré ne peut aller ni dans l'adresse affichée ni dans un champ non secret.
- Export et import : fichier JSON (`format: "ologicos-app-recipe"`, 256 Kio au plus). Un import arrive toujours en brouillon.

## API
Sous `/api/modules/app-catalog` : `GET recipes`, `GET recipes/:id`, `GET modules`, `POST recipes/validate`, `POST recipes`, `PUT|DELETE recipes/:id`, `POST recipes/:id/duplicate`, `GET targets?recipeId=`, `GET lxc/:id/options?node=`, `GET|POST deployments`, `GET deployments/:id`, `POST deployments/:id/cleanup`.

Lancement : `{ recipeId, rev, name, target: { kind, instanceId }, method, params, createInstance, visibility, lxc, confirm: true }` → 202 `{ deploymentId }`. Erreurs : `{ error: "<CODE>", details? }`. Audit : `app.recipe.create|update|delete`, `app.deploy`, `app.deploy.cleanup`, sans valeur de paramètre.

Événements : `app-catalog.deployed`, `app-catalog.deploy_failed` (alerte).

## MCP
`app_catalog_list`, `app_catalog_get` (lecture) ; `app_catalog_targets`, `app_catalog_get_deployment` (lecture, admin) ; `app_catalog_deploy` (validation humaine, admin). Pas de cible LXC par l'IA (mot de passe root à saisir) ni d'écriture de recette.

## Changements par rapport aux versions précédentes
- Les routes `/api/instances/deploy*` et les outils `core_list_instance_deploy_targets` et `core_deploy_instance` n'existent plus : utiliser ceux du module.
- La route `GET /api/modules/docker-manager/templates` n'existe plus. Neuf modèles Docker sont devenus des applications intégrées ; PostgreSQL et MongoDB sont remplacés par les recettes de leurs modules. L'agent Portainer ne monte plus `/var/lib/docker/volumes`.
