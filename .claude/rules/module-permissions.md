---
paths:
  - "modules*/**"
  - "core/backend/src/module-loader/**"
  - "core/shared/**"
---

# Référence — Permissions conditionnelles des modules

Contexte : `CLAUDE.md` §3. À déclarer dans `permissions` de `module.json` ; l'API n'est injectée dans `ctx` que si la permission est déclarée.

| Permission | API injectée | Contrainte clé / Usage |
| :--- | :--- | :--- |
| `mcp:invoke` | `ctx.mcp.listTools`, `callTool` | Transmettre `role` et `modules` (`allowedModules`) ; outils admin refusés aux non-admins. |
| `mcp:guard` | `ctx.mcp.guard({ tools, check })` | `check({ tool, instanceId })` → `null` ou `{ message }` : refuse ces outils pour cette instance à tout appelant sauf le module (Co-Pilote, `/mcp`, modules), avant approbation aussi. Erreur = refus. Ne couvre ni les routes REST ni les outils `noInstance`. Maître seulement (module non délégable). |
| `realtime:user` | `ctx.realtime.emitToUser` | Envoi ciblé vers un utilisateur. |
| `realtime:session` | `ctx.realtime.onClientMessage`, `onSocketDisconnect` | Gestion de session temps réel. |
| `ssh:federate` | `ctx.federation.list`, `resolve` | Accès fédéré aux cibles SSH. |
| `events:subscribe` | `ctx.events.onAny`, `ctx.causality.run` | Abonnement global au bus d'événements. |
| `catalog:read` | `ctx.catalog.listEvents` | Lecture du catalogue d'événements. |
| `notifications:user` | `ctx.notifications.notifyUser(userId, { ref, expiresAt, title, body, actions, token })` | Action à traiter par UN compte (Web Push + téléphones). `title`/`body` en `{ fr, en }`, sans secret ni argument libre ; `actions` ⊂ `approve`, `reject`. Les boutons appellent `POST /api/modules/<id>/actions/<ref>` `{ token, action }` : le module la déclare en `publicRoutes`, garde seulement l'empreinte du jeton (usage unique) et revérifie le compte. Maître seulement. |
| `alerts:read` | `ctx.alerts.resolve(mod, inst, evt)` | Lecture seule de la politique d'alerte effective. |
| `users:credential` | `ctx.users.setNtHash\|getNtHash\|clearNtHash` | Hash NT d'un compte (NTLM), chiffré dans sa fiche ; jamais exposé par une API. |
| `instances:manage` | `ctx.instances.create`, `update` (config seule), `remove` | Instances du module appelant uniquement (quota 402 + validation). `create({ …, ownerId })` : instance **privée** à ce compte ; sans `ownerId`, instance système partagée. |
| `notifications:deliver` | `ctx.notifications.onAlert({ users, deliver })` | Alertes (warning+) pour les comptes rendus par `users()` : mêmes destinataires, anti-répétition et contenu minimal que le Web Push (gravité, type, module). `deliverAction(userId, notice)` facultatif : actions de `notifications:user`. Maître seulement. |
| `storage:provision` | `ctx.storageProvision.createS3Source(cfg, { user })` | Crée uniquement une instance `file-manager` (transport `s3`), privée, accès opérateur/IA/partage à `none`, secret chiffré, quota de licence (402). Délégable : sur satellite, pont du maître borné aux bases référencées (`satellite.databaseRefs`) par une instance du module exécutée sur ce satellite. |
| `databases:resolve` | `ctx.databases.list({ engine })`, `resolve(instanceId)` | Instances PostgreSQL/MongoDB/MySQL/SQL Server/Oracle des modules déclarant `federation.database` ; `resolve` rend les identifiants déchiffrés, usage backend seul (jamais renvoyés, journalisés ni émis). Non délégable aux satellites. |
| `instances:read` | `ctx.instancesIndex.list`, `installedModules` | Index lecture seule des cibles (sans config ni secret). |
| `exposure:read` | `ctx.exposure.list({ moduleId? })` | Expositions ACTIVES déclarées par les modules (`exposes[]` du manifeste, opt-in par instance) : hôte, port, protocole, sous-domaine, middlewares ; sans config ni secret. `onChange(fn)` (maître). Satellite : expositions des instances qu'il exécute. Pour les fournisseurs de reverse proxy. |
| `docker:federate` | `ctx.dockerHosts.list`, `resolve` | Hôtes Docker déclarés (`federation.docker`) ; `resolve` rend la cible déchiffrée pour `ctx.connectors.docker` (`connectors: ["docker"]`, `putArchive` pour écrire des fichiers). Équivaut à root sur l'hôte : usage backend seul, réservé aux modules d'infrastructure. Ouvre aussi `exec` sur les clients de `ctx.connectors.docker`. Satellite : hôtes assignés à ce satellite seulement. |
| `system:policy` | `ctx.policy.get()` | Lecture à chaud de `{ confirmDestructiveTools }`. |
| `integrations:use` | `ctx.integrations.notify\|email\|storage.*` | Hub de connecteurs du cœur sans jamais exposer les secrets. |
| `users:resolve` | `ctx.users.resolve(id)`, `resolveGroup(id)` | Droits courants d'un compte (dont `serviceOnly`, `groupIds`) et membres actifs d'un groupe, en lecture seule. |
| `users:verify` | `ctx.users.verifyPassword(id, mdp)`, `verifyAppPassword(id, mdp, portée)` | Vérifie le mot de passe du portail (protocoles en clair : FTP) ; `{ ok }` seulement, refus des comptes inactifs ou 2FA. `verifyAppPassword` vérifie un mot de passe d'application (portée `ldap`), valable pour les comptes 2FA et externes actifs. |
| `sso:portal` | `ctx.sso.register`, `redeem`, `resolve` | Identification par compte du portail (redirection + ticket à usage unique, maître seulement). Le module décide de l'accès. |
| `deployments:manage` | `ctx.deployments.targets\|lxcOptions\|start\|get\|list\|cleanup\|onFinished\|module\|modules\|preview\|validateRecipe` | Déployer une application sur une machine déclarée (= exécuter en root) et créer l'instance du module lié. Injectée seulement aux modules de `modules/`, sur le maître ; ne rend aucun secret. Le module appelant réserve l'écriture des recettes à `admin`. Détails : `docs/catalogue-applications.md`. |
| `modules:manage` | `ctx.moduleCatalog.list\|refresh\|plan\|apply\|status\|history` | Installer, mettre à jour, retirer des modules (= exécuter du code). Injectée seulement aux modules de `modules/`, sur le maître ; le module appelant doit exiger le rôle `admin` (routes `requireRole('admin')`, outils MCP `adminOnly: true`). |
| `metrics:read` | `ctx.metrics.listSources`, `collection` | Lecture seule des métriques inter-modules (`maxTimeMS`, pas d'écriture). |
| `license:read` | `ctx.license.getStatus\|hasFeature\|canAddInstance` | Lecture seule de l'état de licence. |
| `storage:access` | `ctx.storage.list\|open\|transfer` | Interface de fichiers unifiée (défaut `none` pour opérateur/IA). |
| `storage:mount` | `ctx.storageMounts.register({ list, open })` | Dossiers du module montés dans le gestionnaire de fichiers (`mount:<module>:<instance>:<id>`) avec son propre pilote. Admin seul par défaut ; jamais publiés ni partagés ; maître seulement. |
| `net:listen` | `ctx.listeners.bind(siteId, opts)`, `bindTcp`, `bindUdp` | Partage d'écouteur HTTP/HTTPS ; TCP/UDP brut (un propriétaire par port) ; ports bornés, aucun socket direct (UDP : `udp.send`, `udp.openSession()` plafonnés). `bindUdp` accepte `maxRequest` (défaut 2048), `ratePerIp` (défaut 200/s) et `recvBufferBytes`, plafonnés par le cœur ; `bindTcp` accepte `tls: { certificate: { certificatePem, privateKeyPem, passphrase? } }` (le handler reçoit le socket TLS). Fermer un port TCP attend la fin des connexions : le module détruit les siennes avant `unbindTcp`. |
| `certificates:publish` | `ctx.certificates.publish`, `remove` | Entrées `certificate` du coffre marquées au nom du module (`managedBy`) ; renouvellement propagé aux instances liées. Maître seulement. |
| `certificates:consume` | `ctx.certificates.list`, `resolve`, `onChange` | Certificats gérés **et partagés** ; `resolve` rend la clé privée, usage backend seul. |
| `acme:http01` | `ctx.acmeChallenge.set(token, keyAuth)`, `clear(token)` | Réponse aux défis HTTP-01 sur le port 80, avant le routage des sites ; port ouvert le temps du défi. |
| `ssh:serve` | `ctx.sshServer.create`, `generateHostKey`, `fingerprint`, `parsePublicKey`, `publicKeyMatches` | Serveur SSH/SFTP porté par le cœur (`ssh2`) ; sockets fournis par `ctx.listeners` (`net:listen` requis) ; sous-système SFTP seulement (shell/exec/forward refusés). Pontée vers les satellites (façade locale au nœud, sans état global). |
| `git:provide` | `ctx.gitProvider.register({ repos, branches, resolve, readFile, archive })` | Le module expose ses dépôts aux consommateurs (github, gitea). Chaque méthode reçoit `instanceId`, relit l'instance par `ctx.getInstance` et borne au périmètre configuré ; le jeton ne sort jamais. Sans effet sur un satellite. |
| `git:consume` | `ctx.repositories.sources\|repos\|branches\|releases\|resolve\|readFile\|archive` | Lecture des dépôts par référence `<module>:<instanceId>`. Toujours transmettre `req.currentUser` ou le `principal` MCP ; `null` = usage système, réservé au redéploiement d'une liaison déjà enregistrée. Monte `GET git/sources\|repos\|branches\|releases` (admin, operator). `UNAVAILABLE` sur satellite. |
| `satellites:fanout` | `ctx.satellites.fanout` | Vues globales multi-sites (service maître uniquement). |
