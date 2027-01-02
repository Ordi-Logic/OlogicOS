# Créer un module

Un module vit dans `modules*/<id>/` (`modules/` = requis par le système ; `modules-homelab/`, `modules-pro/`, `modules-enterprise/` selon l'édition ; `npm run new-module <id> -- --edition pro`, puis `npm run catalog`) et n'importe **jamais** le cœur (et le cœur n'importe jamais un module). Il n'utilise que le contexte `ctx` injecté et le SDK `@ologicos/sdk` côté interface.

Les éditions optionnelles sont des sous-modules git : [les initialiser](organisation-modules.md#développer-sur-les-modules-optionnels) avant d'y créer ou modifier un module.

## 1. Générer le squelette

```bash
npm run new-module mon-switch -- "Mon switch"
npm install            # rattache le workspace
```

L'identifiant : minuscules, chiffres, tirets (2–32 caractères, commence par une lettre). Réservés : `ologicos`, `core`, `system`, `api`, `mcp`. La commande remplace partout l'id du modèle (`module.json`, événements, outils MCP, namespace i18n).

## 2. Décrire le module — `module.json`

| Champ | Règle |
|---|---|
| `id` | identique au nom du dossier |
| `instanceConfig.schema` | champs `string number boolean select secret url duration` ; `secret` ou `encrypted: true` ⇒ chiffré AES-256-GCM, masqué `********` en lecture |
| `connectors` | seuls ceux listés sont accessibles via `ctx.connectors` (`rest ssh telnet snmp mongo ipmi mssql pg mysql oracle net docker websocket winrm nut wol`) |
| `jobs[]` | `{ id, handler, defaultInterval }` — handler `(instance, ctx, { signal })` ; peut retourner `{ status: 'ok'|'degraded'|'down' }` |
| `events[]` | nommés `<id>.<événement>` ; `ctx.events.emit` refuse un type non déclaré |
| `mcp.tools[]` | nommés `<id_avec_underscores>_<action>` ; `readOnly: true` si l'outil ne modifie rien (sinon audité et caché aux clés en lecture seule) ; `destructive: true` pour supprimer/redémarrer ; `adminOnly: true` = rôle `admin` exigé (clé API refusée) |
| `mcp.resources[]` | `uriTemplate` commence par `<id>://` et contient `{instanceId}` |

Un manifeste invalide met **le module** en erreur (visible dans l'application) ; il ne fait jamais tomber le cœur.

## 3. Backend (`backend/`)

`index.js` exporte `register(ctx)` et retourne `{ jobs, mcp }`. `ctx = { moduleId, router, connectors, db, events, scheduler, crypto, logger, getInstance }`.

- **Routes** : `ctx.router` est préfixé `/api/modules/<id>` et exige un JWT. Pour une action qui modifie quelque chose : `preHandler: router.requireRole('admin', 'operator')`. Avant de lire une instance : `await ctx.getInstance(id)` (404 si elle n'appartient pas au module).
- **Entrées non fiables** : toute valeur de configuration envoyée vers un processus, une URL ou un chemin se valide (liste blanche), `execFile` sans shell, `shellQuote()` pour SSH.
- **Pannes** : une cible en panne est un *résultat* (`{ status: 'down' }`), pas une exception ; un job qui lève = échec technique (backoff, instance `down` après 3 échecs).
- **Erreurs** : jamais de secret ni de texte brut distant dans un message ou un événement — exposez des codes.
- **Données** : `ctx.db.forInstance(id).collection('x')` — préfixe `mod_<id>_` et filtre `instanceId` imposés ; purgées à la suppression de l'instance. `ctx.db.objectId(valeur?)` crée ou relit un identifiant : un module n'importe jamais `mongodb` (cœur ≥ 0.53.0).
- **Collections de métriques** (`collections` du manifeste) : le cœur y pose un index TTL (7 jours par défaut, sur `timeField` ou `ts`). À réserver aux échantillons ; ne pas y ranger de données durables (épingles, préférences) : ne pas les déclarer, leur collection est créée à la première écriture.

### Onduleurs et réveil (`nut`, `wol`)
- `ctx.connectors.nut.listUps({ host, port })` et `.listVars({ host, port }, nom)` : lecture seule d'un serveur NUT (IPv4 privée).
- `ctx.connectors.wol.wake(mac, { broadcasts })` : paquet magique vers des adresses de diffusion privées.

### Connexion WebSocket persistante (`connectors: ["websocket"]`)
Pour une cible qui pousse ses événements (au lieu d'être interrogée), déclarez `websocket` et ouvrez la session depuis le module :

```js
const ws = await ctx.connectors.websocket.connect({
  url: 'wss://hôte/api/websocket',   // ws(s) uniquement, sans identifiants dans l'URL
  insecure: true,                    // certificat auto-signé / CA privée (par appel)
  pingIntervalMs: 30_000,            // ping natif ; pair muet > 2 intervalles ⇒ fermeture
  connectTimeoutMs: 10_000, maxPayload: 8 * 1024 * 1024, signal,
});
ws.onMessage((msg) => { /* JSON déjà parsé ; un message non JSON est ignoré */ });
ws.onClose(({ code }) => { /* 'CLOSED' | 'TIMEOUT' | 'TLS' | 'CONNECT'… */ });
ws.send({ type: 'ping' });           // objet sérialisé en JSON
ws.close();                          // idempotent ; `connectors.close()` ferme toutes les sessions à l'arrêt
```

Règles : les messages reçus avant le premier `onMessage` sont mis en file (≤ 100) et livrés à l'enregistrement de l'écouteur ; les erreurs sont des codes (`INVALID_TARGET`, `CONNECT`, `TLS`, `TIMEOUT`, `AUTH`, `TOO_LARGE`, `CLOSED`) sans URL ni secret. Le connecteur ne reconnecte pas : le module gère authentification, abonnements, **backoff exponentiel avec gigue** et resynchronisation d'état.

Le scheduler n'a pas de hook de création / suppression d'instance. Modèle recommandé : un job court (`supervise`, 15 s) qui n'appelle pas la cible, ouvre / remplace / ferme la session d'après la configuration de l'instance et renvoie `{ status }` d'après l'état de la session ; les routes et outils MCP créent la session à la demande ; un balayage périodique ferme celles dont `ctx.getInstance` répond 404. Exemple complet : `modules-homelab/home-assistant` (voir son `CLAUDE.md`).

### État au niveau du fichier
Sur un [maître secondaire](maitre-secondaire.md), le même module est chargé deux fois dans un processus (agent satellite et serveur). Le cœur donne à chacun son propre exemplaire des fichiers du module : un `let runtime` au niveau du fichier reste donc sans danger. En revanche, ne partagez rien par `globalThis` ou par un paquet de `node_modules`.

## 4. Interface (`ui/`)

| Fichier | Props | Rôle |
|---|---|---|
| `Widget.tsx` | `{ instanceId, mode: 'single', compact?, variant? }` (+ `instanceIds` si `mode: 'aggregate'`) | vue compacte du bureau pour **une** instance : liste, carrousel et choix d'instance sont gérés par le cœur (`ModuleWidgetWrapper`) ; `compact` = rendu dense en mode liste (facultatif) ; en mode agrégé, poser la classe `hud-instance-list` sur le conteneur direct des lignes d'instances pour bénéficier de l'affichage en colonnes |
| `Workspace.tsx` | `{ initialInstanceId? }` | application dans une fenêtre |
| `Settings.tsx` | `{ moduleId, instance?, onClose }` | seulement si `autoGenerateFromSchema: false` |

**Modèles de widget** : `ui.widget.variants` (`[{ id, defaultSize?: { w, h }, minStackedHeight?, supportsAggregate? }]`, 12 au plus) propose d'autres présentations à l'ajout au bureau et depuis les réglages du widget (engrenage). Libellés dans les locales (`widgetVariants.<id>`) ; `Widget.tsx` reçoit `variant` (absent = standard, à garder comme repli). Un modèle est rendu en `mode: 'single'`, sauf s'il déclare `supportsAggregate: true` : il est alors aussi proposé sur « toutes les instances » et reçoit `instanceIds` avec son `variant` (impose `minCoreVersion: 0.56.0`). `h` et `minStackedHeight` sont en rangées de bureau (environ 96 px). Déclarer des modèles impose `minCoreVersion: 0.54.0`.

Imports autorisés : `react`, `react-i18next` et **`@ologicos/sdk`** (`apiFetch`, `useModuleEvents`, `useInstances`, `InstancePicker`, `HudPanel`, `StatusDot`, `Sparkline`, `Meter`, `Button`, `useAuthRole`…). Règles : aucun texte en dur (`useTranslation('mod:<id>')`), aucune couleur hexadécimale (jetons `text-hud-primary`, `bg-hud-surface`, `border-hud-accent`…). Chaque composant est isolé par une `ErrorBoundary`.

### Lire et agir : `useLiveData`, `useLiveInterval`, `useAction`

N'écrivez ni `setInterval` ni gestion d'état « en cours / erreur » : le SDK le fait.

```ts
// Lecture tenue à jour : en pause si la fenêtre est réduite ou l'onglet caché, jamais deux requêtes à la fois,
// délai maximal, essais espacés en cas d'échec, rechargement après une reconnexion.
const { data, error, reload, stale, updatedAt } = useLiveData((signal) => apiFetch<Status>(url, { signal }), { key: url, everyMs: 10_000 });
// <StaleBadge stale={stale} updatedAt={updatedAt} /> : « Données datant de … » quand l'actualisation échoue.

// Modification : `success` notifie la réussite ou l'échec et ignore un second clic pendant l'exécution.
const { run, busy, error: actionError } = useAction();
await run(() => apiFetch(url, { method: 'DELETE' }), { success: true }); // ou un texte traduit
```

`success` est réservé aux modifications ; une lecture, ou un écran qui affiche déjà sa propre confirmation, l'omet. `useLiveInterval(fn, ms | null)` couvre les suivis qui ne sont pas une simple lecture. Un module qui utilise ces hooks déclare `"minCoreVersion": "0.36.0"` ou plus.

Les UI sont **compilées** avec le frontend : après ajout d'un module, `npm run build -w @ologicos/frontend` (ou relancer `npm run dev`).

#### Instantané rechargé sur événement : `useModuleSnapshot`

```ts
const fetch = useCallback((signal: AbortSignal) => apiFetch<Latest>(`${base(instanceId!)}/latest`, { signal }), [instanceId]);
const { data, error, reload, mutate, lastEventAt } = useModuleSnapshot({ moduleId: 'mon-module', instanceId, fetch, events: 'mon-module.metrics' });
```

Mêmes garanties que `useLiveData`, plus un rechargement sur les événements du module (au plus un toutes les 2 s).
Le badge « Données datant de … » s'affiche seul dans la fenêtre ou le widget ; pour une donnée lue avec `useLiveData`,
appelez `useReportStale(stale, updatedAt)`. Déclarez `minCoreVersion` 0.37.0.

## 5. Traductions — `locales/fr.json` et `en.json`

Mêmes clés dans les deux langues (testé). Les clés du manifeste (`name`, `description`, `label`) y sont résolues. Un événement `<id>.<nom>` se traduit par la clé `events.<nom>`.

### Rendre les événements précis (journal, cloche, toasts)

`events.<nom>` dit ce qui s'est passé ; deux clés facultatives des locales disent **sur quoi** :

- `eventDetails` : gabarit(s) remplis avec le payload, indexés par nom d'événement. Une liste donne des replis, le premier gabarit dont tous les champs existent est utilisé.
  ```json
  "eventDetails": { "disk-high": ["{{mount}} à {{pct}} %", "{{mount}}"] }
  ```
  → « Partition presque pleine : /var à 94 % (web01) ». Sans gabarit, le cœur essaie des champs courants (`entity.name`, `unit`, `name`, `node`, `error`…).
- `eventActions` : phrases des événements d'audit `{ action, target, result, by }`. La clé `<action>:<verbe>` (dernier segment de `target`) est essayée avant `<action>` ; le préfixe `mcp.` est ignoré.
  ```json
  "eventActions": { "power:start": "Démarrage de {{target}}", "backup": "Sauvegarde de {{target}}" }
  ```
  → « Démarrage de qemu/105 : réussi (PVE01) · par admin@exemple.com ». `result` vaut `ok` ou un code d'erreur. `by` = id de l'utilisateur (résolu en courriel par `GET /api/events`) ou `'mcp'`.

Ajoutez aussi l'identifiant de l'entité touchée au payload des alertes **et de leurs rétablissements** (`entity: { id, name }`, ou une clé reconnue comme `unit`, `pool`, `mount`) : le centre d'incidents ouvre un incident par entité.

## Aide utilisateur — `help/fr.md` et `help/en.md`

Obligatoire. L'icône « ? » de la fenêtre du module (et de Pocket) ouvre ce guide, complété automatiquement par une section « Référence » tirée de `module.json` (champs, alertes, tâches, événements, outils IA).

- Mêmes titres, aux mêmes niveaux, dans les deux langues : À quoi sert ce module, Mise en route, Fonctionnalités (un `###` par onglet, widget compris), Configuration, Dépannage.
- Utiliser les libellés exacts de l'interface ; aucun secret ni adresse réelle.
- Markdown sans HTML : écrire les textes entre chevrons entre accents graves.
- Mettre le guide à jour avec les fonctionnalités, et monter la version du module pour que les installations le reçoivent.

## 6. Tester

- Backend : un test avec le chargeur réel, rangé dans `modules*/<id>/test/<nom>.test.js` (`npm test` le ramasse ; exemple de chargeur réel : `core/backend/src/poc-modules.test.js`). Le cœur s'importe par `../../../core/backend/src/…`. Un test du cœur qui charge un module optionnel s'ignore s'il est absent (`needs(id)`, `test-module-paths.js`).
- Le test `modules-i18n` du frontend vérifie parité FR/EN, clés du manifeste et absence de couleur hexadécimale.
- E2E : `npm run test:e2e -w @ologicos/frontend`.

« Terminé » = tests verts · i18n FR+EN complets · aucune couleur en dur · manifeste valide · outils MCP documentés · aucun import module↔cœur.

## 7. Services avancés du cœur (permissions du manifeste)
Ils ne sont injectés dans `ctx` que si `permissions` les liste :
- `mcp:invoke` → `ctx.mcp.listTools / callTool` ; `realtime:user` → `ctx.realtime.emitToUser`.
- `mcp:guard` → `ctx.mcp.guard?.({ tools, check })` : refuser des outils d'un autre module pour certaines instances (ex. `safe-updates`).
- `ssh:serve` → `ctx.sshServer.create({ hostKeys, authenticate, vfs, limits, hooks })` + `generateHostKey`, `fingerprint`, `parsePublicKey`, `publicKeyMatches` : serveur SSH/SFTP porté par le cœur (le module n'importe pas `ssh2`), sockets fournis par `ctx.listeners.bindTcp` (`net:listen` requis) ; maître seulement (voir `docs/serveur-sftp.md`).
- `satellites:fanout` → `ctx.satellites.fanout({ user, method, path, body })` : rejoue une route du module sur les satellites qui l'hébergent (vues globales ; absent sur un satellite, voir `docs/satellites.md`).
- `ssh:federate` → `ctx.federation.list / resolve` (cibles SSH des modules qui déclarent `federation.ssh` ; `resolve` renvoie des secrets : backend uniquement). `databases:resolve` → `ctx.databases.list / resolve` (bases PostgreSQL/MongoDB des modules qui déclarent `federation.database` ; `resolve` renvoie des identifiants : backend uniquement). `realtime:session` → `ctx.realtime.onClientMessage(type, handler)` et `onSocketDisconnect(fn)` (messages `module-message` du navigateur, `sendModuleMessage` côté SDK ; revérifiez rôle et propriété dans le handler). Exemple complet : `modules-pro/ssh-bastion`.
- `events:subscribe` → `ctx.events.onAny(fn)` (tous les événements du bus, enveloppe complète) et `ctx.causality.run({ runId, depth }, fn)` : tout événement émis dans `fn` (même après des `await`, y compris depuis le handler d'un outil MCP d'un autre module) porte `ev.origin = { runId, depth }` (propriété non énumérable, jamais diffusée ni persistée). Sert à l'anti-boucle.
- `catalog:read` → `ctx.catalog.listEvents()` : `[{ moduleId|null, type, label? }]` (événements déclarés par les modules chargés + types `core.*` ; `label` `{fr,en}` repris de `alertDefinitions`).
- `integrations:use` → `ctx.integrations` (hub de connecteurs configurés par l'admin dans Paramètres système → Connecteurs & Intégrations ; `instanceId` omis = instance par défaut de la catégorie) : `notify({ instanceId?, severity, title, message, fields?, attachments? })` et `email.send({ instanceId?, to?, cc?, subject, html?, text?, attachments?, hud? })` retournent `{ ok, code? }` (jamais d'exception : une cible injoignable est un résultat) ; `storage.upload({ instanceId?, path, filename, bufferOrStream, contentType, metadata? })`, `download({ instanceId?, fileIdOrPath })` (→ `{ stream, filename, size, contentType, buffer() }`), `list({ instanceId?, prefix? })`, `delete(...)` lèvent une `IntegrationError` au `code` générique (`NOT_FOUND`, `DISABLED`, `NOT_CONFIGURED`, `AUTH`, `TIMEOUT`, `CONNECT`, `QUOTA`, `TOO_LARGE`…) ; `list({ category })` énumère les instances actives (sans config). Côté UI, `IntegrationPicker` du SDK. Exemples : `modules-pro/report-builder/backend/delivery.js`, `modules-pro/automation-engine/backend/actions.js`.
- `metrics:read` → `ctx.metrics.listSources()` (`[{ moduleId, instances:[{id,name}], collections:[{name,timeField,ttlDays}] }]`) et `ctx.metrics.collection(moduleId, name)` (lecture seule : `find`, `aggregate`, `countDocuments`, `distinct` ; collection déclarée dans `collections` d'un module chargé, `maxTimeMS` 5 s, `$out/$merge/$lookup/$unionWith/$function/$accumulator` refusés). Réservé aux modules transversaux (ex. `custom-charts`).
- Champs de manifeste : `quotaExempt: true` (les instances du module ne consomment pas le quota de licence) ; `singleton: true` (le cœur sème l'unique instance au démarrage, refuse une 2e création et la suppression) ; `viewerWrite: true` (le module applique lui-même la lecture seule du rôle `viewer` sur ses routes non-GET ; par défaut le cœur répond 403 à toute écriture d'un `viewer` sous `/api/modules/<id>`) ; `publicRoutes: [{ method, path }]` (routes du module **sans JWT**, chemin relatif à `/api/modules/<id>` ; à réserver aux appels authentifiés par un secret dans le chemin ou l'en-tête, avec limitation de débit et `logLevel: 'silent'` si le secret est dans l'URL).
- `minCoreVersion: "0.22.0"` : le module n'est pas chargé par un cœur plus ancien. `interactions: [{ module, note: { fr, en } }]` : modules avec lesquels il interagit, affichés par le catalogue (`traefik` est déduit de `exposes`). Ces deux champs exigent OlogicOS 0.22 : un cœur plus ancien rejette le manifeste.



## Clé `copilot` : être branché par l'assistant (optionnel)

Un module qui se connecte à un service déployable en conteneur (base de données, etc.) peut déclarer comment le Co-Pilote doit le provisionner. Ce sont des **données pures** validées au chargement :

```json
"copilot": {
  "aliases": ["mysql", "mariadb"],
  "provisioning": {
    "images": [{ "match": ["mariadb"], "image": "mariadb:11", "port": 3306, "dataPath": "/var/lib/mysql",
                 "env": [{ "key": "MARIADB_ROOT_PASSWORD", "value": "{secret}" }] }],
    "instanceConfig": { "instanceName": "{name}", "host": "{host}", "port": "{port}", "username": "root", "password": "{secret}" },
    "healthTool": "mysql_manager_get_server_health"
  }
}
```

- Placeholders : `{host}` (hôte Docker), `{port}` (port publié), `{secret}` (jeton `core_generate_secret`, jamais en clair), `{name}`.
- Règles vérifiées : `healthTool` est un outil `readOnly` du module ; tout champ secret vaut `{secret}` ; chaque champ requis sans défaut est renseigné.
- Le secret n'est jamais saisi dans le chat : le serveur substitue le jeton après approbation humaine.

### `copilot.recipes` : recettes (playbooks) du module — **obligatoires**

Chaque module (hors `_template`) déclare au moins une recette : un flux multi-étapes que le Co-Pilote sait dérouler (diagnostic, changement encadré…). Données pures, texte en **anglais** (lu par le modèle), validées par le schéma et `semanticErrors` :

```json
"copilot": {
  "recipes": [{
    "id": "target-check",
    "description": "Check a monitored target: status, latency history, immediate probe",
    "triggers": ["is the host up", "la cible répond"],
    "tools": ["ping_monitor_get_status", "ping_monitor_get_history", "ping_monitor_check_now"],
    "steps": ["`ping_monitor_get_status`: …", "…", "…"]
  }]
}
```

- Exposée sous l'id `<moduleId>.<id>` par l'outil cœur `core_list_recipes` (lecture seule) ; le routeur du Co-Pilote la propose, charge d'office ses `tools` (toujours intersectés avec le catalogue autorisé : RBAC, politique, lecture seule) et injecte les `steps` dans le prompt. Une recette de module ne persiste pas d'un tour à l'autre.
- `triggers` : expressions **précises** (minuscules, ≥ 5 caractères, FR + EN) servant de repli sans modèle de routage ; le plus long déclencheur trouvé l'emporte, et un test refuse tout déclencheur partagé entre deux recettes.
- `tools` : au moins un outil du module ; outils du cœur ou d'autres modules permis pour les chaînes inter-modules.
- `steps` : 2 à 12 étapes ordonnées ; toute action `destructive` est précédée d'une annonce du plan et passe par l'approbation humaine ; ne jamais demander ni afficher un secret.

- **Outil `noInstance` exécuté sur un satellite** : clé `satelliteRoute` de l'outil (`{ refArg }` ou `{ instanceArg }`), voir `docs/satellites.md`.

## Propriété et visibilité des instances

Chaque instance porte un `ownerId` et une `visibility` (`private` | `shared`, défaut `shared`). Une instance privée est invisible des autres utilisateurs
(API `/api/instances`, outils MCP agissant pour un utilisateur, événements temps réel, bureaux partagés). `ctx.getInstance(id)` reste un accès **système**
(jobs, handlers) et n'est pas filtré : un module n'a rien à faire de spécial, mais ne doit jamais renvoyer à un utilisateur des données d'une instance
qu'il n'a pas reçue du cœur. Seuls le propriétaire et l'admin modifient ou suppriment une instance ; les autres la lisent et l'utilisent.

## Confirmer une action

Ne pas utiliser `window.confirm` / `window.prompt` : `useConfirm()` de `@ologicos/sdk` affiche une modale thémée et traduite.

```tsx
const { confirm, prompt, dialog } = useConfirm();
// dans le JSX : {dialog}
if (await confirm({ message: t('confirmDelete'), danger: true, expect: name })) remove();
```

`expect` oblige à retaper un texte ; `prompt({ message, initial })` rend la saisie ou `null`.

