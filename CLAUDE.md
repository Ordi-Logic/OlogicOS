# CLAUDE.md — Constitution technique OlogicOS (Ordi-Logic)

Architecture, invariants et conventions globales : **toute modification de code doit les respecter**. Spécificités par module : `modules*/<id>/CLAUDE.md` · API détaillées : `.claude/rules/` · Détail étendu : `docs/`.

## Délégation aux sous-agents (économie de tokens)
- `ologicos-explorer` : toute recherche de fichiers, traçage de routes, vérification de schémas MongoDB ou inspection de > 2 fichiers avant d'éditer.
- `ologicos-mcp-debugger` : débogage, tests isolés (`node --check`, `curl`), validation des paramètres (`instanceId`, schémas MCP) des connecteurs externes.
- N'ouvre pas de gros fichiers ni ne lance de tests bruyants dans le contexte principal si l'un d'eux peut synthétiser.

## 1. Vision & monorepo (npm workspaces)
**OlogicOS** : WebOS modulaire + Serveur MCP centralisé. `core/` est un chef d'orchestre **agnostique** : aucune logique métier d'équipement/service dans le cœur, tout est dans les dossiers de modules (`modules*/`).
- Identité : scope npm `@ologicos/*`, serveur MCP `ologicos-mcp-server`, outils du cœur `ologicos_*`, module `ologicos-copilot`, env `OLOGICOS_*`. Aucune référence à l'ancien nom provisoire.
- `core/backend` : Node.js ESM, Fastify, driver `mongodb` natif (**Mongoose interdit**), Socket.io, Event Bus, Scheduler, MCP, connecteurs mutualisés.
- `core/frontend` : React, TypeScript strict, Vite, Tailwind, Zustand, i18next. `core/shared` : JSON Schemas (`module.schema.json`) et types.
- `modules/` (requis par le système, pour tous), `modules-homelab/`, `modules-pro/`, `modules-enterprise/` : modules autonomes répartis par édition, chacun avec un `catalog.json` (`npm run catalog`) ; les trois éditions optionnelles sont des **sous-modules git** (`git submodule update --init modules-homelab modules-pro modules-enterprise`, puis `npm install --no-save` ; committer dans le sous-module puis le pointeur ; jamais de lockfile qui les cite) ; auto-découverts au démarrage (backend, `MODULES_DIRS`) et via `import.meta.glob` (frontend). Détail : `docs/organisation-modules.md`.

## 2. Règles d'Or (non négociables)
1. **Isolation Core/Modules** : aucun import en dur `core ↔ module` (hors `@ologicos/sdk` en UI) ; découverte par scan de `modules*/*/module.json` (sauf `_template`). Un module n'importe **jamais** de driver brut (`ssh2`, `net-snmp`, `mongodb`, `mssql`…) ni de socket direct : tout passe par `ctx`.
2. **Multi-instance** : 1 à N instances en base (`ModuleInstance`) sauf `"singleton": true`. Aucune config d'équipement en dur ni dans `.env`.
3. **Sécurité & moindre privilège**
   - **Chiffrement** : champs `"encrypted": true` / `"type": "secret"` en AES-256-GCM (`{v: keyId, iv, tag, ct}`) avant insertion, masqués `"********"` en `GET` (jamais réutilisés si l'hôte/URL change).
   - **Auth/RBAC** : JWT 15 min + refresh rotatif (hors `/api/auth/login` et `publicRoutes`). Mutations de module : `router.requireRole('admin','operator')` + `ctx.getInstance(id)` (404 si étrangère). `viewer` = lecture seule (403 sinon, sauf `viewerWrite: true` et son coffre personnel). `allowedModules` (`'*'` ou liste, fusionnée avec les **groupes** : `auth/groups.js`) borne catalogue, instances, événements, jobs, sockets. `serviceOnly` : jamais de session, mot de passe valable pour les modules serveur. Routes admin (`/api/system/*`, `audit_logs`) : `requireRole('admin')`. Détail : `docs/groupes-utilisateurs.md`.
   - **Propriété/visibilité** : instances, coffre, bureaux ont `ownerId` + `visibility` (`private|shared`) ; règle unique `auth/ownership.js` (`canSee`/`canManage`), invisible = 404, appel système (`user === null`) non filtré. **Coffre** : une entrée privée d'autrui est fermée à tous, **admin compris** (`vault/vaultService.js:accessOf`). Une instance partagée peut utiliser un identifiant privé (usage système, jamais révélé).
   - **Zéro fuite de secret** : jamais en clair dans logs, erreurs (codes génériques `TIMEOUT`, `AUTH`…), événements, audit MCP ou chat IA (jetons `secretref:<id>`).
   - **Entrées non fiables** : validation stricte de tout processus/requête/URL (`execFile` sans shell, listes blanches, chemins absolus sans `..`).
4. **FR/EN & multi-thème** : zéro texte en dur en React (`useTranslation('mod:<id>')`, `locales/fr.json` + `en.json`) ; zéro couleur hex en dur (tokens `hud-*` : `bg-hud-surface`, `text-hud-primary`, `border-hud-accent`, `shadow-hud-glow`, `text-hud-ok|warn|danger`…).

## 3. Contrat d'un module
`modules*/<id>/` : `module.json` (validé par `core/shared/schemas/module.schema.json`), `backend/{index,routes,jobs,mcp}.js` (`index.js` exporte `register(ctx)`), `ui/{Widget,Workspace,Settings?}.tsx`, `locales/{fr,en}.json`, `help/{fr,en}.md` (aide utilisateur affichée par l'icône « ? » de la fenêtre : à tenir à jour avec les fonctionnalités). Création : `npm run new-module <id> [-- --edition homelab|pro|enterprise]` (`docs/creer-un-module.md`).
- `ctx` de base : `{ moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance, getInstanceAlertThreshold }`. `db` préfixe `mod_<moduleId>_*` + filtre `instanceId` ; `getInstance(id)` déchiffre les secrets côté backend uniquement.
- Cycle de vie : `register()` peut retourner `onInstanceDisabled(id)`, `onInstanceRemoved(id)`, `instanceHostname(id)`, `onShutdown()` (fermer les connexions longues : flux SSE).
- Manifeste invalide : ignoré avec log, jamais de crash du cœur. IDs réservés : `ologicos`, `core`, `system`, `api`, `mcp`.
- **Permissions conditionnelles** (`permissions` de `module.json`) : chaque API `ctx.*` optionnelle n'est injectée que si déclarée. Table complète : `.claude/rules/module-permissions.md`.

## 4. Événements, jobs & MCP
- **Événements** : `<moduleId>.<event>` déclarés dans `module.json`, traduits dans `events.<nom>` ; seuls `warning`+ ou `persist: true` vont dans `system_events`.
- **Jobs** : `(instance, ctx, { signal })`. Cible injoignable = `{ status: 'ok'|'degraded'|'down' }` (pas d'exception ; exception = backoff exponentiel, `down` après 3 échecs).
- **Outils MCP** : `<id_avec_underscores>_<action>` ; déclarer **obligatoirement** `readOnly: true`, `destructive: true` ou `destructive: false` (`dangerous` n'existe pas). Pas de `list_instances` (déjà `ologicos_list_instances`). Par instance : `instanceId` ou `instanceIds` (1–20, exclusifs) ; `noInstance: true` si transverse ; `singleton` = `instanceId` facultatif ; `adminOnly: true` = rôle `admin` exigé (clé API refusée). Secrets via l'IA : `core_generate_secret` → `secretref:<id>`, ou `approvalSecrets: { fields, bind }` (saisie humaine sur la carte d'approbation).
- Chaque module (hors `_template`) déclare `copilot.recipes[]`.

## 5. Sous-systèmes du cœur
Références détaillées : `.claude/rules/core-subsystems.md` (chargé sur `core/backend/**`) et `docs/` : mises à jour (`mise-a-jour.md`), catalogue de modules (`catalogue-modules.md`), catalogue d'applications (`catalogue-applications.md`, `deploiement-instances.md`), alertes (`regles-alertes.md`), scalabilité (`scalabilite.md`), Pocket PWA (`pocket-pwa.md`), licences (`licences.md`), 2FA/coffre (`2fa.md`, `coffre-fort.md`), identité externe (`fournisseurs-identite.md`), serveur SSO OIDC/forward-auth (`serveur-sso.md`), fichiers (`gestionnaire-fichiers.md`), certificats (`modules/certificates.md`), serveurs Web/SMB/FTP/SFTP/NFS (`serveurs-web.md`, `serveur-*.md`), dépôts GitHub/Gitea partagés (`sources-depots.md`), satellites/cluster/maître secondaire (`satellites.md`, `cluster.md`, `maitre-secondaire.md`), Setup Mode (`bootstrap/`, `setup/`). Détails de module : `modules/<id>/CLAUDE.md` puis `docs/modules/<id>.md`.

## 6. Commandes & « Terminé »
- Local : `cp .env.example .env && npm install && npm run dev` (MongoDB requis) · Docker : `docker compose up -d` (`INSTALL.md`) · Rotation crypto : `npm run crypto:rotate [-- --dry-run]`.
- Tests : `npm test` (backend, `node --test` ; les tests d'un module sont dans `modules*/<id>/test/`) · vrai Mongo : `TEST_MONGO_URI=mongodb://hôte:27017 node --test src/mongo-real.test.js` (dans `core/backend`) · `npm test -w @ologicos/frontend` (Vitest) · `npm run test:e2e -w @ologicos/frontend` (Playwright).
- Déploiement : le backend sert `core/frontend/dist`, `/api`, `/mcp`, `/socket.io` en origine unique, CSP stricte (`script-src 'self'`).
- **Terminé** = tests verts · i18n FR+EN complets · aide `help/{fr,en}.md` à jour · aucune couleur hex en dur · manifeste valide · outils MCP qualifiés (`readOnly`/`destructive`) · aucun import en dur cœur ↔ module.
