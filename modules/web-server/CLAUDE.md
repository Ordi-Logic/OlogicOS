# web-server

Publie en lecture seule les fichiers d'une source du gestionnaire de fichiers ; 1 instance = 1 site. Détail : `docs/serveurs-web.md`.

- **Aucun socket ici** : tout via `ctx.listeners` ; jamais `http`/`https`/`net` pour écouter.
- **Source** : `ctx.storage.open({ serve: true, node }, ref)`, `node = instance.satelliteId ?? null` ; jamais d'écriture. `source` en `storageSource` (disponible sur tous les nœuds).
- **Runtime** : job `sync` (10 s) seule voie d'application (+ route `apply`) ; port occupé/source injoignable = résultat `down`/`degraded`. Multi-nœuds : `sync` par nœud ; stats et journaux portent `node` ; route `endpoints` pour un répartiteur.
- **Requête** (`site.js`) : méthode → HTTPS → IP → débit → décodage unique des segments (`%2f`, `%5c`, NUL, `..` = 400) → `/_ologicos/*` (seul endroit acceptant `POST`, ≤ 4 Kio) → auth (cookie sans état) → dotfiles/motifs → source. Erreurs source = 404/502/503 génériques.
- **Secrets** : mots de passe `scrypt`, jetons SHA-256 (valeur non conservée), clé TLS chiffrée `ctx.crypto` (volatile sur satellite). Jamais dans journaux/événements/audit/MCP ; aucun outil MCP ne renvoie/crée de secret en clair.
- **Stats** : visiteurs = empreintes salées ; top IP admin seulement ; l'IA ne reçoit jamais d'IP brute.
- **Pages de connexion** : gabarits sans JS ni ressource externe, variables échappées, CSP stricte, HTML perso ≤ 256 Kio (`validateCustomHtml`), jamais lu comme du code.
- **SSO portail** (`sso:portal`, maître seulement, `SSO_UNAVAILABLE` sur satellite) : URL de retour tirée de l'état signé, jamais d'un paramètre ; état lié au cookie `olws-sso` ; le module décide de l'accès, jamais de mot de passe portail dans le site.
- **Tests** : `core/backend/src/web-server.test.js`, `satellite-serve.test.js`, `listeners/listeners.test.js`.
