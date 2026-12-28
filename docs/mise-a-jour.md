# Mises à jour d'OlogicOS (GitHub Releases)

Le cœur vérifie périodiquement les releases GitHub, affiche les notes de version et installe la mise à jour en 1 clic
ou automatiquement. Réglages : **Paramètres système → Mises à jour & Versions** (admin uniquement).

## Réglages (`system_settings.updater`)

| Clé | Défaut | Rôle |
|---|---|---|
| `enabled` | `true` | Active la vérification périodique |
| `githubRepo` | `Ordi-Logic/OlogicOS` | `propriétaire/dépôt` |
| `githubToken` | — | Optionnel (dépôt privé / quota API). **Chiffré AES-256-GCM**, masqué `********`, abandonné si le dépôt change, couvert par `npm run crypto:rotate` |
| `releaseChannel` | `stable` | `stable` ignore brouillons et pré-versions |
| `checkIntervalHours` | `6` (1–168) | Fréquence de vérification |
| `updateMode` | `manual` | `manual`, `auto-patch`, `auto-minor`, `auto-all` (SemVer : une version **majeure** n'est jamais automatique sauf `auto-all`) |
| `maintenanceWindow` | 02 h → 05 h | En mode automatique, n'installe que dans la fenêtre (fuseau « Général ») ; passage de minuit géré |
| `backupBeforeUpdate` | `true` | `tar.gz` du code + dump JSON de la configuration Mongo dans `backups/updates/` (5 derniers conservés) |

Variables d'environnement : `DEPLOYMENT_MODE` (`docker`, `standalone`, `git` — auto-détecté), `UPDATER_RESTART`
(`exit` | `systemd` | `pm2`), `UPDATER_RESTART_TARGET`, `UPDATER_HEALTH_TIMEOUT_S` (30), `UPDATER_DOCKER_WEBHOOK_URL`/`_TOKEN`.

## Mode standalone / git (`DEPLOYMENT_MODE=standalone|git`)

1. **Vérification** du tag (regex stricte, release éligible), pré-contrôles (dossier parent inscriptible, `tar`/`git`).
2. **Sauvegarde** (si activée).
3. **Téléchargement** de l'archive (hôtes GitHub uniquement, taille bornée ; la release **doit** publier un asset `*.tar.gz` et son `*.sha256`/`SHA256SUMS`, sinon la mise à jour est refusée avec `CHECKSUM_MISSING`) ou `git fetch --tags` + `checkout` du tag (mode git).
4. **Modules optionnels** : le staging est rendu conforme au [catalogue de modules](catalogue-modules.md) (modules retirés, versions compatibles), avant le build. Depuis la 0.23, l'archive ne contient plus que `modules/` : les modules optionnels en service sont reportés ou mis à jour à cette étape (voir [passage à la 0.23](catalogue-modules.md#passage-à-la-023)).
5. **Build en staging** (`<racine>.staging` : `npm ci`, ou `npm install` si des modules optionnels sont ajoutés à la release, `npm run build`, `npm prune --omit=dev`). Un échec supprime le staging : **l'instance en cours reste intacte**.
6. **Bascule atomique** par `rename` : `<racine>` → `<racine>.previous`, staging → `<racine>`. `.env`, `backups/` et les modules ajoutés localement sont reportés.
7. **Redémarrage** : le processus se termine (code 0) et le superviseur le relance. Un **chien de garde détaché** (`core/backend/scripts/updater-watchdog.mjs`, état dans `<racine>.updater/`) sonde `/api/health` pendant 30 s ; sans réponse saine il arrête le nouveau processus, restaure `<racine>.previous` (le code échoué est gardé dans `<racine>.failed`) et redémarre → statut `rolled_back`.

Exigences : le **dossier parent** de l'application doit être inscriptible par l'utilisateur du service, sinon `NOT_WRITABLE` (ex. : installer dans `/opt/ologicos/app` avec `/opt/ologicos` appartenant à `ologicos`, et non directement dans `/opt/OlogicOS`) ; le service doit être relancé
automatiquement après `exit 0` — systemd : `Restart=always`, et soit `KillMode=process` soit un service autorisé à utiliser `systemd-run` (sinon la mise à jour est refusée avec `WATCHDOG_UNAVAILABLE`, car le chien de garde serait tué avec le service) ; PM2 : `autorestart` (défaut) ; sinon `UPDATER_RESTART=systemd|pm2` + `UPDATER_RESTART_TARGET`.

### Windows (installateur `install.ps1`)

Windows interdit de renommer un dossier occupé (répertoire courant du serveur, `cmd.exe`, modules `.node` ouverts) : la bascule n'est donc **pas** faite par le serveur mais par le chien de garde, **serveur arrêté** :

1. Après le build, l'updater écrit `<racine>.updater\hold`, lance le chien de garde (cwd = dossier d'état, jamais l'application) et quitte.
2. `run.cmd` (marqueur `ologicos-hold`) ne relance pas le serveur tant que `hold` existe (garde-fou : levé seul après ~10 min) et ne garde aucun dossier courant dans l'application.
3. Le chien de garde réessaie `rename` jusqu'à l'arrêt du processus (≤ 90 s), échange les dossiers, lève `hold`, puis sonde `/api/health`. Échec de santé : `hold` posé, nouveau processus tué (pid), dossiers restaurés, `hold` levé. Bascule impossible : instance précédente relancée, statut `rolled_back`.

Outils : `%SystemRoot%\System32\tar.exe` (bsdtar, jamais un GNU tar du PATH), `npm` lancé via le shell (`.cmd`), environnement Windows minimal transmis (jamais de secret). Liens physiques NTFS à la place de `cp -al`.
Une installation créée avec une ancienne version de `install.ps1` a un `run.cmd` sans marqueur : la mise à jour est refusée (`WINDOWS_RUNNER_OUTDATED`) jusqu'au remplacement de `run.cmd` (réexécuter l'installateur dans un nouveau dossier ou copier le `run.cmd` généré). PM2 sous Windows n'est pas pris en charge pour la mise à jour automatique.

Restauration manuelle : arrêter le service, `mv <racine> <racine>.failed && mv <racine>.previous <racine>`, redémarrer.

## Publier une release (assets obligatoires)

Les releases GitHub du dépôt sont **immuables** : aucun asset ne peut être ajouté après publication. Une release sans archive ni `SHA256SUMS` est donc définitivement inutilisable par l'updater (`CHECKSUM_MISSING`) et impose une nouvelle version.

1. Fusionner le bump de version, puis créer et pousser le tag `v<version>`.
2. `npm run release:assets` (ou `-- <version> --out <dossier>`) : produit `release-assets/OlogicOS-<version>.tar.gz` (`git archive`, préfixe `OlogicOS-<version>/`) et `SHA256SUMS`.
3. Créer la release **en brouillon avec les assets**, puis la publier :
   `gh release create v<version> --draft --verify-tag --notes-file notes.md release-assets/*` puis `gh release edit v<version> --draft=false --latest`.

## Mode Docker (`DEPLOYMENT_MODE=docker`)

Une image est immuable et le conteneur n'a pas (et ne doit pas avoir) le socket Docker : OlogicOS **n'écrase pas** son propre conteneur.
Configurez `UPDATER_DOCKER_WEBHOOK_URL` (Watchtower HTTP API, webhook Portainer…) : le bouton « Installer » appelle ce webhook (POST JSON
`{ tag, version, repo }`, jeton optionnel `UPDATER_DOCKER_WEBHOOK_TOKEN`). Sans webhook : mise à jour manuelle (`docker compose pull && up -d`).
Les modules, eux, s'installent sans recréer le conteneur : voir [catalogue-modules.md](catalogue-modules.md#docker).
Aucun rollback automatique de l'image dans ce mode (le `HEALTHCHECK` de l'image et l'orchestrateur gardent la main) ; l'historique est clos au
démarrage suivant si la version cible est atteinte.

## Pages restées ouvertes

`GET /api/build` (authentifiée) liste les fichiers hachés de l'`index.html` servi. La page la compare aux siens à l'ouverture de session, à chaque reconnexion, au retour sur l'onglet et toutes les 5 min, puis propose « Recharger ». Si un fragment est introuvable et que le build a changé, la page se recharge seule, une fois par build (une saisie non enregistrée dans une autre fenêtre est perdue). Sur le bureau comme dans Pocket, un bandeau signale un serveur injoignable après 3 s.

## API et temps réel

`GET /api/system/updater/status`, `POST /check`, `POST /apply { targetTag }` (verrou : 409 `UPDATE_IN_PROGRESS`), `GET /history` — rôle `admin`.
Socket.io (salle admin) : `system.update.progress` (`checking → backing_up → downloading → building → switching → restarting → completed | failed | rolled_back`)
et `system.update.available`. Événements du bus : `system.update.available|restarting|completed|failed|rolled_back`.

## MCP

`core_check_system_updates` (`readOnly`) et `core_trigger_system_update` (`destructive: true` — validation humaine dans le Co-Pilote).
Les deux exigent une clé à accès complet ; le déclenchement est limité à 2 appels / 10 min.
