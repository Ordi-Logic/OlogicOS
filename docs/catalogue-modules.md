# Catalogue de modules

Le module **Catalogue** (`modules/module-catalog`, administrateurs seulement) installe, met à jour et retire les modules optionnels par lot. Un lot suit le même chemin qu'une mise à jour d'OlogicOS : préparation à côté de l'application, vérifications, bascule, puis retour arrière automatique si OlogicOS ne répond plus.

Les modules de `modules/` sont requis par le système : le catalogue ne les modifie jamais.

## Utilisation
1. Choisir les modules à installer, mettre à jour ou retirer.
2. **Vérifier le lot** : versions, dépendances npm, blocages.
3. **Appliquer et redémarrer**. La compilation dure d'une à quelques minutes, sans interruption ; seul le redémarrage coupe le service.
4. Recharger la page pour afficher les nouveaux modules.

Un lot demande un accès à GitHub et au registre npm, et environ 1,5 Go de mémoire libre pour compiler l'interface. Mesuré sur 8 cœurs : 50 s par lot, dont 6 s d'interruption.

## Premier démarrage
L'assistant propose les modules à l'étape 2, avant la création du compte : un module doit être chargé pour qu'on puisse lui créer des instances.

- Les cases cochées sont les modules voulus : décocher retire, cocher installe. Le profil choisi précoche des modules absents (`setup/profiles.js`), sans jamais en décocher.
- Après le lot, la page se recharge et l'assistant reprend à l'étape Administrateur. Seuls le nom, le profil, le fuseau et le jeton d'installation sont gardés le temps du rechargement (`sessionStorage`).
- L'étape est passable : sans accès à GitHub, avec un lot bloqué ou en échec, l'installation continue.
- Routes, fermées dès l'installation terminée et soumises au jeton d'installation hors connexion locale : `GET` et `POST /api/system/setup/modules` (installation et retrait seulement), `GET /api/system/setup/modules/status` (états et codes, sans journal). `POST /api/system/setup/complete` répond `409 modules_busy` pendant un lot.

## Règles

| Code | Raison |
|---|---|
| `MODULE_REQUIRED` | Module requis par le système |
| `HAS_INSTANCES` | Le module à retirer a encore des instances, même désactivées |
| `CORE_TOO_OLD` | Le module exige une version plus récente d'OlogicOS (`minCoreVersion`) |
| `LOCAL_MODULE` | Module ajouté à la main, absent des dépôts : le retirer détruirait la seule copie |
| `CLUSTER_ACTIVE` | Le module à retirer ou mettre à jour a une instance répartie sur plusieurs nœuds (les instances en cause sont nommées). Les installations ne sont pas bloquées |
| `LOCAL_CHANGES` | Mode git avec des modifications non validées ou des commits non poussés |
| `DEV_SUBMODULES` | Poste de développement : une édition est un sous-module git initialisé |
| `PLAN_STALE` | Le dépôt a changé depuis le récapitulatif |
| `UPDATE_IN_PROGRESS` | Une mise à jour d'OlogicOS ou un autre lot est en cours |
| `SUPERVISOR_REQUIRED` | Conteneur lancé avec une autre commande que celle de l'image |

- **Données** : retirer un module garde ses données en base. Un module à instance unique garde aussi son instance, masquée jusqu'à sa réinstallation.
- **Mise à jour disponible** : c'est le contenu publié qui compte (hash du dossier), pas seulement le numéro de version.
- **Module en erreur après un lot** : OlogicOS reste en service ; le module est signalé dans le catalogue et dans l'historique.

## Dépôts
Les modules viennent de `Ordi-Logic/OlogicOS-modules-homelab`, `-pro` et `-enterprise` (branche `main`). Un module s'exécute avec tous les droits du serveur : les dépôts se changent **par l'environnement seulement**, jamais depuis l'interface.

```bash
OLOGICOS_MODULES_REPO_HOMELAB=proprietaire/depot
OLOGICOS_MODULES_REPO_PRO=proprietaire/depot
OLOGICOS_MODULES_REPO_ENTERPRISE=proprietaire/depot
```

Le jeton GitHub des **Paramètres système → Mises à jour** sert s'il est défini. Sans jeton, GitHub limite à 60 requêtes par heure ; le catalogue garde donc sa lecture une heure.

Contrôles avant installation : archive lue au même commit que le catalogue, ni lien ni chemin sortant du dossier, hash du dossier égal à celui de GitHub, manifeste valide, chargement du backend dans un processus séparé sans secrets.

## Fonctionnement

| Élément | Rôle |
|---|---|
| `core/backend/src/modules-catalog/` | Moteur : `source` (dépôts), `plan` (règles), `service` (lot), `lock`, `inventory` |
| `core/backend/src/updater/switchover.js` | Bascule et reprise, communes aux mises à jour et aux lots (verrou partagé) |
| `<données>/modules-lock.json` | Modules installés par le catalogue (édition, version, commit, hash) et modules retirés. Écrit après le contrôle de santé |
| `core/frontend/build-modules.json` | Modules compilés dans l'interface, écrit par `npm run build` |

- **Mise à jour d'OlogicOS** : avant la compilation, les modules retirés le restent, et chaque module installé garde sa version la plus récente compatible. Dépôt injoignable : la version en service est conservée.
- **Réparation** : au démarrage, si les modules attendus, présents et compilés diffèrent, un lot de réparation part tout seul, une seule fois par état constaté. En mode git, seul l'événement `system.modules.repair_needed` est émis.

## Passage à la 0.23
La 0.23 ne livre plus les modules optionnels. Au premier démarrage d'une installation qui a déjà des comptes, les modules livrés jusqu'en 0.22 et jamais retirés (`modules-catalog/legacy.js`) sont inscrits dans `modules-lock.json`, et ceux qui manquent sont réinstallés par un lot (**adoption**, une seule fois). Une installation neuve n'adopte rien.

- Mise à jour intégrée en natif : les modules sont conservés pendant la mise à jour, l'adoption les inscrit sans recompiler s'ils sont identiques.
- Docker, ou dossiers vidés : ils sont retéléchargés et recompilés. **Internet requis** ; comptez quelques minutes pendant lesquelles ces modules sont absents. Les instances, leurs réglages et leurs données sont conservés.
- Hors ligne : nouvel essai toutes les 15 minutes.
- Elle est permise en cluster, et en mode git si le checkout est propre.
- Échec du lot : événement `system.modules.repair_needed` ; les modules s'installent alors depuis le catalogue.

## Docker
L'image n'est jamais modifiée. Un lot est compilé dans `/srv/ologicos/builds/<n>` ; le superviseur (`core/backend/scripts/docker-supervisor.mjs`, commande de l'image) lance le build actif, vérifie `/api/health` et revient au précédent en cas d'échec.

- Volume `ologicos_builds:/srv/ologicos` conseillé. Sans lui, un conteneur recréé démarre depuis l'image, puis la réparation remet les modules choisis.
- Nouvelle image : les anciens builds sont supprimés et la réparation recompile les modules choisis.
- Un `docker-compose.yml` qui remplace `command` par `node core/backend/src/server.js` désactive le catalogue (`SUPERVISOR_REQUIRED`).

## Satellites
Après un lot, le maître demande à chaque satellite de même version d'installer les mêmes modules, un satellite à la fois ; un satellite hors ligne est traité à sa reconnexion. Voir [satellites.md](satellites.md).

## API et événements
- REST (admin), sous `/api/modules/module-catalog` : `GET /catalog`, `/status`, `/history` ; `POST /refresh`, `/plan`, `/apply` (`{ install, update, remove, expect }`).
- MCP : `module_catalog_list` (lecture) et `module_catalog_apply` (validation humaine). Rôle `admin` exigé : une clé API n'y a pas accès.
- Événements : `system.modules.completed|failed|rolled_back|repair_needed`, réémis en `module-catalog.*` pour les alertes. Progression Socket.io : `system.modules.progress`.

## Copies orphelines dans `modules/` (installations venant de 0.18 ou antérieure)

L'updater d'alors recopiait dans `modules/` les modules déplacés en 0.19 : ils y gardaient leur ancien code, étaient « Requis par le système » et faisaient échouer la compilation des lots. Au démarrage, avant le chargement des modules (`modules-catalog/relocate.js`), chaque id de `legacy.js` trouvé dans `modules/` rejoint le dossier de son édition, puis est remis à la version publiée (`relocated` du lock). Si le dossier d'édition contient déjà le module, la copie orpheline est déplacée dans `data/orphan-modules/` ; un dossier d'édition sans `module.json` y est aussi déplacé. Rien n'est écrasé : une copie déjà présente est gardée, la suivante est nommée `<id>-2`. Rien n'est fait en Docker, avec des sous-modules initialisés ou sur un dossier suivi par git.
