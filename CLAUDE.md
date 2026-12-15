# CLAUDE.md — Constitution Technique de la plateforme OlogicOS (par Ordi-Logic)

Ce fichier définit l'architecture, les invariants et les conventions globales. **Toute modification ou création de code doit impérativement respecter ces règles.**
*(Les spécificités par module résident dans `modules/<id>/CLAUDE.md` ; les références API détaillées dans `.claude/rules/`).*

---

## 1. Vision & Architecture Monorepo (npm workspaces)

Plateforme **OlogicOS** (éditée par **Ordi-Logic**) : **WebOS modulaire** doublée d'un **Serveur MCP (Model Context Protocol)** centralisé.
- **Principe fondamental :** `core/` est un **chef d'orchestre agnostique**. Aucune logique métier spécifique à un équipement/service dans le cœur ; tout réside dans `/modules/*`.
- **Identité :** produit `OlogicOS`, éditeur `Ordi-Logic`, scope npm `@ologicos/*`, serveur MCP `ologicos-mcp-server`, outils du cœur `ologicos_*`, module Co-Pilote `ologicos-copilot`, variables d'environnement `OLOGICOS_*`. Aucune référence à l'ancien nom provisoire ne doit subsister.
- `core/backend` : Node.js (JavaScript ESM, Fastify), driver `mongodb` natif (**Mongoose interdit**), Socket.io, Event Bus, Scheduler, Serveur MCP, Connecteurs mutualisés.
- `core/frontend` : React, TypeScript strict, Vite, Tailwind CSS, Zustand, i18next.
- `core/shared` : JSON Schemas (`module.schema.json`) et types TypeScript partagés.
- `modules/*` : Modules autonomes auto-découverts au démarrage (backend) et à la compilation via `import.meta.glob` (frontend).

---

## 2. Règles d'Or (Invariants Non Négociables)

1. **Isolation stricte Core vs Modules :**
   - Aucun import en dur `core -> module` ou `module -> core` (hors `@ologicos/sdk` en UI). Découverte uniquement par scan dynamique de `/modules/*/module.json` (en ignorant `_template`).
   - Un module n'importe jamais de drivers bruts (`ssh2`, `net-snmp`, `mongodb`, `mssql`…) : il utilise exclusivement les services injectés via `ctx` (`ctx.connectors`, `ctx.db`, `ctx.events`, `ctx.crypto`).
2. **Principe Multi-Instance :**
   - Tout module supporte **1 à N instances** en base (`ModuleInstance` dans MongoDB), sauf ceux déclarés `"singleton": true` dans `module.json`. Aucune config d'équipement en dur ni dans `.env`.
3. **Sécurité & Moindre Privilège :**
   - Champs `"encrypted": true` (ou `"type": "secret"`) de `module.json` chiffrés en **AES-256-GCM** (`{v: keyId, iv, tag, ct}`) via `core/backend/src/crypto` avant insertion MongoDB, et masqués (`"********"`) dans toute réponse HTTP `GET` (jamais réutilisés si la cible hôte/URL change).
   - Routes API protégées par **JWT** court (15 min) + refresh rotatif par défaut (sauf `/api/auth/login` et `publicRoutes` déclarées dans le manifeste).
   - Routes de mutation d'un module : `router.requireRole('admin', 'operator')` en `preHandler` et vérification `ctx.getInstance(id)` (404 si l'instance n'appartient pas au module).
   - **RBAC cœur** (`auth/rbac.js`, `auth/access.js`) : `viewer` = lecture seule (403 sur toute méthode non-GET sous `/api/modules/<id>`, sauf manifeste `viewerWrite: true`) ; `allowedModules` (`'*'` ou liste) borne catalogue, instances, événements, jobs, sockets. Comptes : `/api/system/users*` ; réglages : `/api/system/settings` (collection `system_settings`, repli sur `.env`, appliqués à chaud via `settings.onChange`) ; journal : `audit_logs` (`app.audit(req, action, …)`, **jamais** de secret). Toutes ces routes exigent `requireRole('admin')` côté serveur.
   - **Jamais de secret** dans les logs, les messages d'erreur (codes génériques uniquement : `TIMEOUT`, `AUTH`…), les payloads d'événements ou l'audit MCP.
   - **Entrées non fiables :** valider strictement tout paramètre destiné à un processus, une requête ou une URL (`execFile` sans shell, listes blanches, chemins absolus sans `..`).
4. **Bilinguisme (FR / EN) & Multi-Thème obligatoires :**
   - **Zéro texte en dur** dans les composants React (`useTranslation('mod:<id>')` avec `locales/fr.json` et `locales/en.json`).
   - **Zéro couleur hexadécimale en dur** dans le JSX/CSS des modules : utiliser exclusivement les tokens sémantiques `hud-*` (`bg-hud-surface`, `text-hud-primary`, `border-hud-accent`, `shadow-hud-glow`, `text-hud-ok|warn|danger`…).

---

## 3. Contrat d'un Module (`/modules/<module-id>`)

```text
modules/<module-id>/
├── module.json          # Manifeste validé contre core/shared/schemas/module.schema.json
├── backend/
│   ├── index.js         # Exporte register(ctx) -> routes, jobs et handlers MCP
│   ├── routes.js        # Routes Fastify montées sous /api/modules/<module-id>
│   ├── jobs.js          # Fonctions exécutées par le scheduler par instanceId
│   └── mcp.js           # Implémentation des outils/ressources MCP déclarés
├── ui/
│   ├── Widget.tsx       # Vue compacte pour le bureau OlogicOS
│   ├── Workspace.tsx    # Application complète dans une fenêtre OlogicOS
│   └── Settings.tsx     # (Optionnel) UI de config si autoGenerateFromSchema = false
└── locales/
    ├── fr.json          # Traductions françaises (namespace mod:<module-id>)
    └── en.json          # Traductions anglaises
```

### Contexte `ctx` & Conventions de nommage
- **Contexte de base :** `{ moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance }` (`db` préfixe `mod_<moduleId>_*` avec filtre `instanceId` ; `getInstance(id)` déchiffre les secrets côté backend uniquement ; `getInstanceAlertThreshold(instanceId, eventKey)` → seuil d'alerte effectif de l'instance).
- **Services conditionnels (clé `permissions` du manifeste) :** `mcp:invoke` (`ctx.mcp.listTools`, `ctx.mcp.callTool`), `realtime:user` (`ctx.realtime.emitToUser`), `realtime:session` (`ctx.realtime.onClientMessage`, `onSocketDisconnect`), `ssh:federate` (`ctx.federation.list`, `resolve`), `events:subscribe` (`ctx.events.onAny`, `ctx.causality.run`), `catalog:read` (`ctx.catalog.listEvents`), `alerts:read` (`ctx.alerts.resolve(moduleId, instanceId, eventType)` : politique d'alerte effective, lecture seule), `instances:manage` (`ctx.instances.create({name,config,tags})` / `remove(id)` : instances du module appelant UNIQUEMENT, via `createInstancesService` donc quota de licence 402 et validation du manifeste ; avec l'outil MCP `noInstance: true` — non `readOnly` — l'outil est appelable sans `instanceId`, `ctx.instance = null`), `system:policy` (`ctx.policy.get()` → `{ confirmDestructiveTools }`, réglage global lu à chaud), `integrations:use` (`ctx.integrations.notify|email.send|storage.upload|download|list|delete|list` : hub de connecteurs du cœur, cf. ci-dessous), `metrics:read` (`ctx.metrics.listSources()`, `ctx.metrics.collection(moduleId, name)` : lecture seule des collections de métriques déclarées par les autres modules, `maxTimeMS` imposé, étapes d'écriture refusées).
- **Hub d'intégrations (`core/backend/src/integrations/`, collection `system_integrations`) :** instances nommées `IntegrationInstance` (`category` notification|email|storage, `driver`, `isDefault` unique par catégorie, `enabled`, `config` + `secrets` AES-256-GCM avec AAD `integration:<id>:<champ>`). Les modules n'importent jamais SMTP/S3/Drive/SFTP : ils passent par `ctx.integrations` (permission `integrations:use`), sans jamais recevoir la config déchiffrée. `notify`/`email.send` retournent `{ ok, code }` ; `storage.*` lèvent `IntegrationError` (codes génériques). Drivers déclarés dans `integrations/schema.js` (source unique : validation serveur + formulaire UI). Routes `/api/system/integrations*` (admin ; `options` = admin+operator sans config), UI : Paramètres système → « Connecteurs & Intégrations », sélecteur `IntegrationPicker` du SDK. Rotation : `npm run crypto:rotate` couvre aussi ces secrets. Outils MCP cœur : `core_list_integrations` (readOnly), `core_send_notification` (`destructive: true`), `core_storage_list_files` (readOnly).
- **Mises à jour GitHub Releases (`core/backend/src/updater/`, section `updater` de `system_settings`, collections `system_update_history` / `system_update_state`) :** vérification périodique (timer interne, pas le scheduler des modules), SemVer strict (majeur jamais automatique hors `auto-all`), pipeline sauvegarde → téléchargement/SHA-256 → build en staging → bascule `rename` → redémarrage supervisé, **chien de garde détaché** (`scripts/updater-watchdog.mjs`) qui restaure la version précédente si `/api/health` n'est pas sain sous 30 s. Mode Docker : webhook uniquement (jamais de socket Docker). Jeton GitHub = secret AES-256-GCM (AAD `system:updater:githubToken`, couvert par `crypto:rotate`). Routes `/api/system/updater/*` (admin), Socket.io `system.update.progress` (salle admin), outils MCP `core_check_system_updates` (readOnly) et `core_trigger_system_update` (`destructive: true`). Détails : `docs/mise-a-jour.md`.
- **Règles d'alertes & anti-battement par instance (`core/backend/src/alerts/`, champ `module_instances.alertPolicies`) :** chaque module déclare ses alertes dans `module.json` → `alertDefinitions[]` (`eventKey` = type d'événement du bus déclaré dans `events`, `label`/`description` `{fr,en}`, `defaultEnabled|Severity|ConsecutiveCount|Threshold`). Le cœur valide (`semanticErrors`), expose `GET|PUT /api/instances/:id/alert-policies` (PUT/reset = admin, audité) et génère l'onglet « Règles d'alertes & seuils » de la modale d'instance (`AlertPoliciesPanel`). Politique par alerte : `enabled`, `consecutiveCount` (1–20), `cooldownMinutes`, `severityOverride`, `thresholdOverride`. **`incident-center` (permission `alerts:read`, `ctx.alerts.resolve`) applique le Gatekeeper avant tout NOUVEL incident** : désactivée → ignorée, cooldown, sévérité, et si `consecutiveCount>1` l'alerte reste « en observation » (collection persistée `pending`, `GET /observing`) jusqu'à `(N−1) × intervalle de polling` sans rétablissement (les modules n'émettent qu'aux transitions : on compte le temps, pas les émissions) ; un événement de rétablissement remet le compteur à zéro. Bus, journal Events et automation-engine restent bruts. Les collecteurs lisent un seuil par `await ctx.getInstanceAlertThreshold(instanceId, eventKey)` (`thresholdOverride ?? defaultThreshold.value ?? null`) ; ne déclarer `defaultThreshold` que si le collecteur l'utilise réellement (un seuil déjà porté par la config d'instance, ex. `usageWarnPct`, reste la source unique et n'est pas redéclaré). Outils MCP cœur `core_list_instance_alerts` (readOnly) et `core_configure_instance_alerts` (`destructive: true`). Détails : `docs/regles-alertes.md`.
- **Scalabilité (`core/backend/src/events/`, `module-loader/write-buffer.js`, `system/perf-monitor.js`, `system/load-sim.js`) :** scheduler à étalement déterministe (`hash(instanceId:jobId)` + ±5 %), concurrence globale (`MAX_CONCURRENT_JOBS`, 12) + par hôte + **par protocole** (ssh 4, snmp 6, db 6, http 8, déduit de `connectors` du manifeste), single-flight (`skippedCycles`), circuit breaker 60 s → 2 min → 5 min. Les `insertOne` sur les collections déclarées dans `collections` sont groupés (2 s / 50 docs, flush avant lecture). Les événements `info` non persistés sont diffusés en `metrics.batch` (500 ms, rooms `module:<id>`), `warning`+ restent immédiats. `GET /api/system/performance` (admin), outil MCP `core_get_performance` (`readOnly`), simulateur de charge admin (`/api/system/performance/simulate`, instances virtuelles en mémoire uniquement). Détails : `docs/scalabilite.md`.
- **Vue mobile Pocket (PWA) :** `core/frontend/src/shell/pocket/`, bascule `useViewportMode()` (< 768 px). Les modules y contribuent uniquement par `ui.pocket` du manifeste (`chat`, `incidents`, `quickActions`) ; actions exécutées par `POST /api/pocket/actions` (admin/operator, outil résolu côté serveur). `useIsPocket()` exporté par `@ologicos/sdk`. Service worker : jamais `/api`, `/mcp`, `/socket.io`. Détails : `docs/pocket-pwa.md`.
- **Premier démarrage & Setup Mode (`core/backend/src/bootstrap/`, `setup/`, `routes/setup.js`, `core/frontend/src/setup/`) :** zéro configuration. `DATA_DIR` = `OLOGICOS_DATA_DIR` › `/data/ologicos` (conteneur) › `./data` (natif, ignoré par git, **reporté par l'updater**). `autoSecrets.js` génère `JWT_SECRET` / `MASTER_ENCRYPTION_KEY` dans `${DATA_DIR}/secrets/keys.json` (0600) si absents de l'env (valeurs `change-me*` = absentes) et **refuse d'en fabriquer une nouvelle** si la base contient déjà des données. `MONGO_URI` (alias `MONGODB_URI`) › `${DATA_DIR}/config/runtime.json` (URI chiffrée AES-256-GCM) › `mongodb://127.0.0.1:27017`. `launcher.js` : si MongoDB est injoignable, serveur « setup-only » (santé 200 + assistant) qui bascule seul vers le serveur complet (retry 10 s ou URI enregistrée) — jamais de crash en boucle. Routes publiques `/api/system/setup/*` (`status`, `test-mongo`, `network-scan`, `detect-ollama`, `catalog`, `recovery-key`, `complete`) : **403 dès qu'un admin existe ET `setupCompleted`** (document `_id:'setup'` de `system_settings`, porte aussi le verrou atomique) ; hors connexion locale (sans en-tête de proxy) elles exigent le jeton d'installation `X-Setup-Token` (`OLOGICOS_SETUP_TOKEN` ou `data/secrets/setup-token`). `complete` = séquence compensée (rollback si échec). Une installation existante (admin déjà là) est marquée terminée au démarrage. Découverte : plages privées ≤ /22 uniquement, scan TCP natif du cœur (le cœur n'importe jamais un module).
- **Licences signées hors-ligne (`core/backend/src/licensing/`, `routes/license.js`, doc `_id:'license'` de `system_settings`, `scripts/generate-license.js`) :** clé `OLOGIC-V1.<payload>.<signature>` Ed25519 vérifiée localement (`crypto.verify(null, …)` sur `OLOGIC-V1.<payload>`), clé publique dans `publicKey.js` (surcharge `OLOGICOS_LICENSE_PUBLIC_KEY`), jamais de requête réseau. Éditions `community` (5 instances actives, aucune option) / `pro` / `enterprise` ; états `active` → `grace_period` (14 j, droits inchangés) → `expired` (limites Community pour les NOUVEAUX ajouts seulement : instances et supervision existantes jamais coupées). Quota appliqué dans `createInstancesService` (création + réactivation ; modules `singleton` exemptés) → `402 LICENSE_INSTANCE_LIMIT_REACHED` `{limit,current,edition}` ; fonctionnalités : `app.requireFeature(f)` / `app.license.hasFeature(f)` / `ctx.license.hasFeature(f)` → `402 LICENSE_FEATURE_REQUIRED`, appliquées à la création/modification seulement (cœur : `auto-updater`, `integrations-pro` ; modules : `ai-copilot`, `report-builder`, `incident-escalation`). Modules : permission `license:read` → `ctx.license.getStatus|hasFeature|canAddInstance` (lecture seule). Routes `GET /api/system/license`, `POST …/activate` et `DELETE` (admin, audités sans la clé) ; outil MCP `core_get_license` (readOnly) ; événements `system.license.grace_started|expired`. UI : Paramètres système → « Licence & Édition ». La clé privée vit hors dépôt (`secrets/`, ignoré par git). Détails : `docs/licences.md`.
- **Manifeste invalide :** ignoré au démarrage avec log, **jamais** de crash du cœur. Ids réservés : `ologicos`, `core`, `system`, `api`, `mcp`.
- **Événements :** nommés `<moduleId>.<event>` (déclarés dans `module.json`, traduits dans `events.<nom>`). Seuls `warning`+ ou `persist: true` sont stockés dans `system_events` (TTL `EVENTS_TTL_DAYS`).
- **Jobs :** `(instance, ctx, { signal })`. Une cible injoignable est un *résultat* (`{ status: 'ok'|'degraded'|'down' }`), pas une exception (exception = backoff exponentiel, `down` après 3 échecs).
- **Outils MCP :** nommés `<id_avec_underscores>_<action>` (ex. `ping-monitor` → `ping_monitor_*`). Le cœur injecte `instanceId` et passe `ctx.instance`. Déclarer `readOnly: true` ou `destructive: true` (la clé `dangerous` n'existe pas). Ne pas créer d'outil `list_instances` (déjà couvert par `ologicos_list_instances`).

---

## 4. Commandes, Exploitation & Définition de « Terminé »

- **Exécution :**
  - Local : `cp .env.example .env && npm install && npm run dev` (MongoDB requis).
  - Docker : `docker compose up -d` (aucun `.env` requis). Guide complet : `INSTALL.md`.
  - Nouveau module : `npm run new-module <id>` (voir `docs/creer-un-module.md`).
  - Rotation crypto : `npm run crypto:rotate [-- --dry-run]`.
- **Tests :**
  - Backend : `npm test` (`node --test`). Contre un vrai Mongo : `TEST_MONGO_URI=mongodb://hôte:27017 node --test src/mongo-real.test.js` dans `core/backend` (crée/supprime uniquement `ologicos_test_<aléa>`).
  - Frontend & E2E : `npm test -w @ologicos/frontend` (Vitest) · `npm run test:e2e -w @ologicos/frontend` (Playwright : bureau + modules réels + build CSP).
- **Exploitation (Phase 8) :** Le backend sert en origine unique `core/frontend/dist` (`FRONTEND_DIR`), `/api`, `/mcp` et `/socket.io` avec CSP stricte (`script-src 'self'`, thème initial dans `public/theme-init.js`, HSTS uniquement si `COOKIE_SECURE=true`).
- **Définition de « terminé » :** Tests verts · i18n FR+EN complets · aucune couleur hex en dur · manifeste valide · outils MCP documentés (`readOnly`/`destructive`) · aucun import en dur entre cœur et modules.