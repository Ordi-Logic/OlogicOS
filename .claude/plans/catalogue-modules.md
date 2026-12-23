## État d'avancement
- [x] Phase 1 — Préparer et publier les dépôts (0.22)
- [x] Phase 2 — Moteur et module Catalogue (0.22) ; reste à valider : Docker et Windows réels
- [x] Phase 3 — Assistant de premier démarrage (0.22)
- [x] Phase 4 — Retrait du core (0.23) ; reste à valider avant release : Docker et Windows réels, 0.21 → 0.23 direct, assistant sur installation neuve

## Décisions / écarts notables
- Phase 1 : les 3 dépôts `Ordi-Logic/OlogicOS-modules-{homelab,pro,enterprise}` sont publiés ; les resynchroniser avant chaque release avec `scripts-private/sync-module-repos.sh`.
- Phase 1 : `lockfile.test.js` vérifie encore toutes les racines présentes (la 0.22 livre les modules et `npm ci` en dépend) ; la restriction à `modules/` passe en phase 4.
- Phase 1 : historique des dépôts par `git subtree split` (depuis le déplacement des modules seulement).
- Phase 1 : les tests de module importent le cœur ; ils ne tournent que dans un checkout d'OlogicOS. `npm test` exige Node ≥ 21 (globs).
- Phase 2 : Docker = builds dans `/srv/ologicos/builds/<n>` et superviseur, image intacte (au lieu de 3 volumes `modules-*`, qui masqueraient les modules d'une nouvelle image).
- Phase 2 : les mises à jour sont détectées par le hash d'arbre git du dossier, pas par la version (rarement incrémentée).
- Phase 2 : l'instance d'un `singleton` retiré est conservée et masquée (la supprimer purgerait ses données). `modules-lock.json` contient aussi `removed[]`, sinon une mise à jour du cœur ramènerait les modules retirés.
- Phase 2 : `install.sh` et `install.ps1` inchangés, ils refusent déjà un dossier `app` existant.
- Phase 2 : validé de bout en bout en natif et avec un satellite (faux dépôts). **Non validé : image et superviseur dans un vrai conteneur, bascule sur un vrai Windows** — à faire avant la release 0.22.
- Phase 2 : la mise à jour du cœur prend la dernière version publiée de chaque module compatible ; un module cassé sur `main` ferait échouer le build (sans dommage : staging supprimé). Vérifier les dépôts avant chaque release.
- Phase 3 : l'étape « Modules » permet aussi le retrait (en 0.22 tous les modules sont livrés, il n'y a rien à installer). Présélection par profil = modules absents seulement. `recommended` (inutilisé) devient `modules` dans `setup/profiles.js`.
- Phase 3 : validé en natif dans Chromium (retrait, réinstallation depuis le dépôt public, rechargement, fin de l'assistant).
- Release 0.22 : mise à jour 0.21.0 → 0.22.0 validée en natif (vraie instance 0.21, faux GitHub local, base jetable). Docker et Windows réels toujours non validés.
- Phase 4 : « lock = tous les modules présents » ne suffisait pas (image Docker sans modules). Adoption au premier démarrage des installations existantes : `modules-catalog/legacy.js` (41 modules ; docker-manager et linux-host-monitor sont au cœur), champ `adoption` du lock.
- Phase 4 : lockfile sans sous-modules ; en développement `npm install --no-save`. Sous-module initialisé → `DEV_SUBMODULES` (catalogue et mise à jour).
- Phase 4 : validé avec un vrai serveur et les dépôts publics (installation neuve : rien d'adopté ; compte existant sans modules : 41 restaurés).
- Phase 4 : échecs E2E antérieurs, présents aussi sur `main` : desktop, vault, prod, home-assistant, poc.

# Catalogue de modules OlogicOS

## Contexte
Tous les modules sont livrés avec le core. Objectif : sortir `modules-homelab/`, `modules-pro/`, `modules-enterprise/` dans des dépôts publics, les installer / retirer / mettre à jour par lot depuis un module « Catalogue » et depuis l'assistant de premier démarrage. `modules/` reste dans le dépôt actuel, obligatoire et non supprimable.

**Décisions prises** : sous-modules git (l'archive de release ne contient pas leur contenu) · installation libre sans contrôle de licence · dépôts créés avec historique · mises à jour des modules dans le même lot · Docker en installation à chaud.

## Deux releases (protège les installations existantes)
La mise à jour actuelle (`updater/strategies/standalone.js`, `carryOver`) recopie les modules absents de la release **après** `npm ci` + build : retirer les modules d'un coup casserait leur UI.
- **0.22** : dépôts créés, moteur + catalogue + assistant ; le core livre encore les modules.
- **0.23** : modules optionnels retirés du dépôt core.

## Phase 1 — Préparer et publier les dépôts (0.22)
1. **Manifeste** (`core/shared/schemas/module.schema.json`) : ajouter `minCoreVersion` et `interactions: [{ module, note: {fr,en} }]`. `module-loader/index.js` refuse (avec log) un module dont `minCoreVersion` dépasse la version du core.
2. **Catalogue** (`scripts/generate-catalog.js`) : ajouter à chaque entrée `minCoreVersion`, `singleton`, `interactions`. L'interaction avec Traefik est déduite automatiquement de `exposes` (web-server, immich, plex…).
3. **Tests autonomes** : déplacer les ~45 tests de `core/backend/src/*.test.js` propres à un module optionnel vers `modules-*/<id>/test/` ; `npm test` les inclut par glob. Les tests transverses restent au core et s'ignorent si le module est absent (`test-module-paths.js`). `lockfile.test.js` ne vérifie plus que `modules/`.
4. **Dépôts** : `git subtree split --prefix=modules-<édition>` puis `gh repo create Ordi-Logic/OlogicOS-modules-{homelab,pro,enterprise} --public` et push. `catalog.json` se retrouve à la racine ; ajouter `LICENSE` et `README.md`. Publication immédiate.
5. **Jusqu'à la 0.23** : les dossiers restent des fichiers ordinaires du core (l'archive 0.22 doit contenir les modules) ; on développe dans le core et on synchronise les dépôts publics avec `git subtree split` + push avant chaque release.

## Phase 2 — Moteur et module Catalogue (0.22)

### Service cœur `core/backend/src/modules-catalog/`
- **Sources** : les 3 dépôts officiels, configurables par environnement seulement (jamais depuis l'UI, car un module s'exécute avec tous les droits).
- **Lecture** : résoudre le SHA de `main`, lire `catalog.json` à ce SHA, télécharger l'archive du même SHA et n'extraire que `<id>/`. Réutiliser `updater/github.js`, `downloadFile` et `extractArchive` ; refuser liens symboliques et `..`, valider le manifeste et l'id.
- **État** : `data/modules-lock.json` (`id → édition, version, sha`).
- **Lot** `{ install, update, remove }` : un plan (validation, dépendances npm, redémarrage), puis une seule exécution.
- **Règles de retrait** : jamais un module de `modules/` ; refusé s'il reste une instance, même désactivée (`instances.list({ moduleId })`). Pour un `singleton`, dont l'instance est créée automatiquement, elle ne bloque pas et est supprimée. Les données `mod_<id>_*` sont conservées (réinstallation possible).
- **Exécution native** (pipeline de l'updater) : copie dans un staging → application du lot → `npm install --include=dev` → `npm run build` → `prune` → `verifyStaging` → `swap` → watchdog avec rollback. Verrou partagé avec la mise à jour du core. Ajouter à `carryOver` une liste d'exclusion pour ne pas recopier les modules retirés. `npm install` remplace `npm ci`, le lockfile du core ne couvrant que `modules/`.
- **Progression** : Socket.io, sur le modèle de `system.update.progress`.
- **Cluster** : lot refusé en mode cluster dans cette première version (les nœuds divergeraient).

### Docker
- `Dockerfile` : l'image garde sources et devDependencies, fichiers possédés par l'utilisateur d'exécution.
- `docker-compose.yml` : volumes pour les 3 dossiers `modules-*` et le cache npm.
- Stratégie sans `swap` : sauvegarde des dossiers et de `dist`, installation, build dans `dist.next`, remplacement, redémarrage ; restauration en cas d'échec.
- Au démarrage du conteneur, si les modules présents diffèrent de ceux compilés (conteneur recréé), recompiler avant de lancer le serveur. Cela demande un accès réseau.

### Mise à jour du core et satellites
- `updater/index.js` : avant le build du staging, rendre les dossiers optionnels conformes à `modules-lock.json` (dernière version compatible avec le nouveau core, sinon copie actuelle).
- **Filet 0.21 → 0.23 direct** : un marqueur écrit au build liste les modules compilés ; s'il diffère des modules présents au démarrage, lancer automatiquement un lot de réparation. Vérifier qu'un module aux dépendances manquantes n'empêche pas `/api/health`.
- `scripts/install.sh` / `install.ps1` : préserver les modules installés lors d'une réinstallation.
- Satellites : le maître transmet la liste (id + SHA) ; le satellite installe les mêmes, sans build.

### Module `modules/module-catalog/` (singleton)
- Nouvelle permission `modules:manage` → `ctx.moduleCatalog`, injectée **uniquement** aux modules situés dans `modules/` (`module-loader/index.js`, `.claude/rules/module-permissions.md`).
- Routes réservées à `admin`, auditées.
- UI : liste par édition avec recherche, version installée et disponible, version minimale du core, « interagit avec… », nombre d'instances (retrait grisé si > 0), panier → récapitulatif → Appliquer → progression → rechargement. FR/EN, tokens `hud-*`.
- MCP : `module_catalog_list` (`readOnly`), `module_catalog_apply` (`destructive: true`, réservé aux admins ; non exposé si le MCP ne peut pas le garantir).
- Événements d'échec et de succès, `copilot.recipes[]`.

## Phase 3 — Assistant de premier démarrage (0.22)
- Nouvelle étape « Modules » dans `FirstRunWizard.tsx`, **avant** la création du compte et la découverte : un module doit être chargé pour créer ses instances, et le redémarrage perdrait la saisie du mot de passe.
- Routes `GET/POST /api/system/setup/modules` dans `routes/setup.js`, même garde (jeton d'installation) et même service.
- Présélection par profil (`setup/profiles.js`). Après application : attendre `/api/health`, recharger, reprendre à l'étape suivante.
- Étape passable, et non bloquante sans accès Internet.

## Phase 4 — Retrait du core (0.23)
- Dernière synchronisation, `git rm -r` des 3 dossiers, puis `git submodule add` de chaque dépôt au même chemin. `modules-lock.json` des installations existantes = tous les modules présents.
- Développement : `git submodule update --init modules-homelab modules-pro modules-enterprise` (pas `--recursive`, à cause de `scripts-private` privé) ; après un changement, committer aussi le pointeur dans le core. Le catalogue lit `main` des dépôts, pas le pointeur.
- Vérifier en mode `git` et en mode archive : dossiers vides après installation, `git status` propre après installation d'un module dans un sous-module non initialisé, mise à jour sans perte. Un développeur avec sous-modules initialisés ne doit pas voir le catalogue écraser ses dépôts (refuser le lot dans ce cas).
- Ajuster `Dockerfile`, `package-lock.json`, `new-module.js`, tests E2E, `scripts-private/release-assets.mjs`.
- Docs : `docs/organisation-modules.md`, `docs/mise-a-jour.md`, `docs/creer-un-module.md`, nouveau `docs/catalogue-modules.md`, `CLAUDE.md`.

## Vérification
- `npm test`, Vitest et Playwright verts avec **et** sans les modules optionnels ; `npm run catalog -- --check`.
- Tests unitaires du moteur avec une fausse source (patron de `updater.test.js`) : archive hostile, retrait avec instance, module obligatoire, `minCoreVersion`, échec de build → rollback.
- Bout en bout sur une copie jetable, en natif puis en Docker : assistant avec 2 modules → lot (ajout + mise à jour + retrait) → redémarrage → build en échec volontaire → mise à jour du core.
- Migration : installation 0.21 → 0.22 → 0.23, et 0.21 → 0.23 direct.
- Base de test : uniquement des bases jetables `ologicos_test_*`.

## Livraison
Phase par phase, avec une PR par phase et un point d'arrêt avant la publication des dépôts et avant la phase 4.
