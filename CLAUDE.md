# CLAUDE.md — Constitution Technique de la plateforme OlogicOS (par Ordi-Logic)

Ce fichier définit l'architecture, les invariants et les conventions globales. **Toute modification ou création de code doit impérativement respecter ces règles.**
*(Spécificités par module : `modules/<id>/CLAUDE.md` · Références API détaillées : `.claude/rules/`).*

---

## 1. Vision & Architecture Monorepo (npm workspaces)

Plateforme **OlogicOS** (éditeur **Ordi-Logic**) : **WebOS modulaire** doublée d'un **Serveur MCP (Model Context Protocol)** centralisé.

- **Principe fondamental :** `core/` est un **chef d'orchestre agnostique**. Aucune logique métier spécifique à un équipement ou service dans le cœur ; tout réside dans `/modules/*`.
- **Identité :** produit `OlogicOS`, éditeur `Ordi-Logic`, scope npm `@ologicos/*`, serveur MCP `ologicos-mcp-server`, outils du cœur `ologicos_*`, module Co-Pilote `ologicos-copilot`, variables d'env `OLOGICOS_*`. Aucune référence à l'ancien nom provisoire ne doit subsister.
- **`core/backend` :** Node.js (JS ESM, Fastify), driver `mongodb` natif (**Mongoose interdit**), Socket.io, Event Bus, Scheduler, Serveur MCP, Connecteurs mutualisés.
- **`core/frontend` :** React, TypeScript strict, Vite, Tailwind CSS, Zustand, i18next.
- **`core/shared` :** JSON Schemas (`module.schema.json`) et types TypeScript partagés.
- **`modules/*` :** Modules autonomes auto-découverts au démarrage (backend) et à la compilation via `import.meta.glob` (frontend).

---

## 2. Règles d'Or (Invariants Non Négociables)

1. **Isolation stricte Core vs Modules**
   - Aucun import en dur `core -> module` ou `module -> core` (hors `@ologicos/sdk` en UI). Découverte uniquement par scan dynamique de `/modules/*/module.json` (en ignorant `_template`).
   - Un module n'importe **jamais** de drivers bruts (`ssh2`, `net-snmp`, `mongodb`, `mssql`…) ni de sockets directs : il passe exclusivement par `ctx`.
2. **Principe Multi-Instance**
   - Tout module supporte **1 à N instances** en base (`ModuleInstance` dans MongoDB), sauf si `"singleton": true` dans `module.json`. Aucune config d'équipement en dur ni dans `.env`.
3. **Sécurité & Moindre Privilège**
   - **Chiffrement :** champs `"encrypted": true` (ou `"type": "secret"`) de `module.json` chiffrés en **AES-256-GCM** (`{v: keyId, iv, tag, ct}`) avant insertion MongoDB, et masqués (`"********"`) dans toute réponse `GET` (jamais réutilisés si l'hôte/URL change).
   - **Auth & RBAC :** routes protégées par **JWT** court (15 min) + refresh rotatif (hors `/api/auth/login` et `publicRoutes` du manifeste). Mutations de module : `router.requireRole('admin', 'operator')` + vérification `ctx.getInstance(id)` (404 si étrangère). `viewer` = lecture seule (403 sur non-GET sauf `viewerWrite: true`). `allowedModules` (`'*'` ou liste) borne catalogue, instances, événements, jobs et sockets. Routes admin (`/api/system/*`, `audit_logs`) exigent `requireRole('admin')`.
   - **Propriété & visibilité :** instances, entrées du coffre et bureaux ont un `ownerId` et une `visibility` (`private` | `shared`) ; règle unique dans `core/backend/src/auth/ownership.js` (`canSee`/`canManage`), ressource invisible = 404, appel système (`user === null`) jamais filtré. Une instance partagée peut utiliser un identifiant privé (usage par le système, jamais révélé).
   - **Zéro fuite de secret :** jamais de secret en clair dans les logs, erreurs (codes génériques : `TIMEOUT`, `AUTH`…), payloads d'événements, audit MCP ou chat IA (utiliser les jetons opaques `secretref:<id>`).
   - **Entrées non fiables :** validation stricte pour tout processus, requête ou URL (`execFile` sans shell, listes blanches, chemins absolus sans `..`).
4. **Bilinguisme (FR / EN) & Multi-Thème**
   - **Zéro texte en dur** dans React : `useTranslation('mod:<id>')` avec `locales/fr.json` et `locales/en.json`.
   - **Zéro couleur hexadécimale en dur** dans le JSX/CSS des modules : utiliser uniquement les tokens `hud-*` (`bg-hud-surface`, `text-hud-primary`, `border-hud-accent`, `shadow-hud-glow`, `text-hud-ok|warn|danger`…).

---

## 3. Contrat d'un Module (`/modules/<module-id>`)

```text
modules/<module-id>/
├── module.json          # Manifeste validé contre core/shared/schemas/module.schema.json
├── backend/
│   ├── index.js         # Exporte register(ctx) -> routes, jobs, MCP, lifecycle hooks
│   ├── routes.js        # Routes Fastify montées sous /api/modules/<module-id>
│   ├── jobs.js          # Jobs exécutés par le scheduler par instanceId
│   └── mcp.js           # Implémentation des outils/ressources MCP déclarés
├── ui/
│   ├── Widget.tsx       # Vue compacte pour le bureau OlogicOS
│   ├── Workspace.tsx    # Application complète dans une fenêtre OlogicOS
│   └── Settings.tsx     # (Optionnel) UI de config si autoGenerateFromSchema = false
└── locales/
    ├── fr.json          # Traductions françaises (namespace mod:<module-id>)
    └── en.json          # Traductions anglaises
```

### Contexte `ctx` de base
`{ moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance, getInstanceAlertThreshold }`
- `db` préfixe `mod_<moduleId>_*` avec filtre `instanceId`.
- `getInstance(id)` déchiffre les secrets côté backend uniquement.
- **Cycle de vie :** `register()` peut retourner `onInstanceDisabled(id)`, `onInstanceRemoved(id)` et `instanceHostname(id)`.
- **Manifeste invalide :** ignoré au démarrage avec log (**jamais** de crash du cœur). IDs réservés : `ologicos`, `core`, `system`, `api`, `mcp`.

### Permissions conditionnelles (`permissions` dans `module.json`)

| Permission | API injectée | Contrainte clé / Usage |
| :--- | :--- | :--- |
| `mcp:invoke` | `ctx.mcp.listTools`, `callTool` | Transmettre `role` et `modules` (`allowedModules`) ; outils admin refusés aux non-admins. |
| `realtime:user` | `ctx.realtime.emitToUser` | Envoi ciblé vers un utilisateur. |
| `realtime:session` | `ctx.realtime.onClientMessage`, `onSocketDisconnect` | Gestion de session temps réel. |
| `ssh:federate` | `ctx.federation.list`, `resolve` | Accès fédéré aux cibles SSH. |
| `events:subscribe` | `ctx.events.onAny`, `ctx.causality.run` | Abonnement global au bus d'événements. |
| `catalog:read` | `ctx.catalog.listEvents` | Lecture du catalogue d'événements. |
| `alerts:read` | `ctx.alerts.resolve(mod, inst, evt)` | Lecture seule de la politique d'alerte effective. |
| `users:credential` | `ctx.users.setNtHash\|getNtHash\|clearNtHash` | Hash NT d'un compte (NTLM), chiffré dans sa fiche ; jamais exposé par une API. |
| `instances:manage` | `ctx.instances.create`, `update` (config seule), `remove` | Instances du module appelant uniquement (quota 402 + validation). |
| `instances:read` | `ctx.instancesIndex.list`, `installedModules` | Index lecture seule des cibles (sans config ni secret). |
| `system:policy` | `ctx.policy.get()` | Lecture à chaud de `{ confirmDestructiveTools }`. |
| `integrations:use` | `ctx.integrations.notify\|email\|storage.*` | Hub de connecteurs du cœur sans jamais exposer les secrets. |
| `users:resolve` | `ctx.users.resolve(id)` | Droits courants d'un compte en lecture seule. |
| `users:verify` | `ctx.users.verifyPassword(id, mdp)` | Vérifie le mot de passe du portail (protocoles en clair : FTP) ; `{ ok }` seulement, refus des comptes inactifs ou 2FA. |
| `sso:portal` | `ctx.sso.register`, `redeem`, `resolve` | Identification par compte du portail (redirection + ticket à usage unique, maître seulement). Le module décide de l'accès. |
| `metrics:read` | `ctx.metrics.listSources`, `collection` | Lecture seule des métriques inter-modules (`maxTimeMS`, pas d'écriture). |
| `license:read` | `ctx.license.getStatus\|hasFeature\|canAddInstance` | Lecture seule de l'état de licence. |
| `storage:access` | `ctx.storage.list\|open\|transfer` | Interface de fichiers unifiée (défaut `none` pour opérateur/IA). |
| `net:listen` | `ctx.listeners.bind(siteId, opts)` | Partage d'écouteur HTTP/HTTPS (ports bornés, aucun socket direct). |
| `satellites:fanout` | `ctx.satellites.fanout` | Vues globales multi-sites (service maître uniquement). |

---

## 4. Conventions Événements, Jobs & MCP

- **Événements :** `<moduleId>.<event>` (déclarés dans `module.json`, traduits dans `events.<nom>`). Seuls `warning`+ ou `persist: true` sont stockés dans `system_events`.
- **Jobs :** `(instance, ctx, { signal })`. Une cible injoignable retourne `{ status: 'ok'|'degraded'|'down' }` (pas d'exception ; exception = backoff exponentiel, `down` après 3 échecs).
- **Outils MCP :** nommés `<id_avec_underscores>_<action>`. Déclarer **obligatoirement** `readOnly: true`, `destructive: true` ou `destructive: false` (clé `dangerous` inexistante).
  - Ne pas créer de `list_instances` (déjà couvert par `ologicos_list_instances`).
  - Outils par instance : acceptent `instanceId` ou `instanceIds` (1–20, exclusifs) ; `noInstance: true` si transverse ; `singleton` = `instanceId` facultatif.
  - Secrets via l'IA : `core_generate_secret` → jeton `secretref:<id>` (jamais en clair dans le chat), ou `approvalSecrets: { fields, bind }` pour saisie humaine sur la carte d'approbation.
  - Chaque module (hors `_template`) doit déclarer `copilot.recipes[]`.

---

## 5. Architecture des Sous-Systèmes du Cœur (Références)

- **Hub d'intégrations (`core/backend/src/integrations/`) :** SMTP, S3, Drive, SFTP, notifications chiffrés (`crypto:rotate`). UI : `IntegrationPicker`.
- **Mises à jour GitHub (`core/backend/src/updater/`) :** SemVer strict, build en staging + chien de garde `updater-watchdog.mjs`. Docker : webhook uniquement. Détails : `docs/mise-a-jour.md`.
- **Règles d'alertes (`core/backend/src/alerts/`) :** `alertDefinitions[]` dans le manifeste, Gatekeeper anti-battement dans `incident-center`. Détails : `docs/regles-alertes.md`.
- **Scalabilité (`core/backend/src/events/`, `write-buffer.js`) :** étalement déterministe, concurrence par protocole, circuit breaker, buffer d'écriture groupé. Détails : `docs/scalabilite.md`.
- **Vue mobile Pocket PWA :** contribution via `ui.pocket` et `useIsPocket()`. Détails : `docs/pocket-pwa.md`.
- **Premier démarrage & Setup Mode (`bootstrap/`, `setup/`) :** zéro config, `autoSecrets.js`, mode `setup-only` si Mongo injoignable, verrou atomique dès qu'un admin existe.
- **Licences hors-ligne Ed25519 (`licensing/`) :** `community` (5 instances actives), `pro`, `enterprise`. Quota 402 sur ajouts/réactivations uniquement (existant jamais coupé). Détails : `docs/licences.md`.
- **2FA TOTP & Coffre-fort (`auth/totp.js`, `vault/`) :** TOTP RFC 6238, postes de confiance, chiffrement enveloppe DEK par entrée (`vaultBindings`). Détails : `docs/2fa.md`, `docs/coffre-fort.md`.
- **Fichiers & Ouverture inter-modules (`storage/`, `ui.fileOpener`) :** pilotes unifiés avec suite `conformance.js`. Détails : `docs/gestionnaire-fichiers.md`, `docs/editeur-de-fichiers.md`.
- **Impression réseau (`modules/printers`) :** interopérabilité via `ctx.mcp.callTool` (`printers_submit_document`). Détails : `modules/printers/CLAUDE.md`.
- **Serveurs Web (`listeners/`) :** partage de port par `Host`/SNI, lecture locale de fichiers uniquement (`serveAccess: read`). Détails : `docs/serveurs-web.md`.
- **Serveur SMB (`modules/smb-server`) :** écoute TCP brute (`ctx.listeners.bindTcp`), dossiers = sources du gestionnaire de fichiers avec droits par dossier bornés par `shareAccess` (appelant `{ share: true, node }`, écriture possible). Détails : `docs/serveur-smb.md`, `modules/smb-server/CLAUDE.md`.
- **Serveur FTP/FTPS (`modules/ftp-server`) :** passif seulement (aucun `PORT`/`EPRT`), ports de contrôle et passifs via `ctx.listeners.bindTcp`, arbre = racine facultative + sous-montages (chacun avec `userFolder`), FTPS explicite, comptes portail via `users:verify`. Détails : `docs/serveur-ftp.md`, `modules/ftp-server/CLAUDE.md`.
- **Satellites & Cluster — Enterprise (`satellites/`, `cluster/`) :** agent sortant HTTPS avec empreinte TLS épinglée (pas de MongoDB), délégation via `satelliteId` et `placement` (`single|failover|replicated`). Détails : `docs/satellites.md`, `docs/cluster.md`.

---

## 6. Commandes & Définition de « Terminé »

- **Exécution :**
  - Local : `cp .env.example .env && npm install && npm run dev` (MongoDB requis).
  - Docker : `docker compose up -d` (aucun `.env` requis, voir `INSTALL.md`).
  - Nouveau module : `npm run new-module <id>` (voir `docs/creer-un-module.md`).
  - Rotation crypto : `npm run crypto:rotate [-- --dry-run]`.
- **Tests :**
  - Backend : `npm test` (`node --test`). Vrai Mongo : `TEST_MONGO_URI=mongodb://hôte:27017 node --test src/mongo-real.test.js` (dans `core/backend`).
  - Frontend & E2E : `npm test -w @ologicos/frontend` (Vitest) · `npm run test:e2e -w @ologicos/frontend` (Playwright).
- **Déploiement :** le backend sert `core/frontend/dist`, `/api`, `/mcp` et `/socket.io` en origine unique avec CSP stricte (`script-src 'self'`).
- **Définition de « terminé » :** Tests verts · i18n FR+EN complets · aucune couleur hex en dur · manifeste valide · outils MCP qualifiés (`readOnly`/`destructive`) · aucun import en dur entre cœur et modules.
