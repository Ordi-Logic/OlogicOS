# Module `web-server` (Serveur web, catégorie « Serveur ») — spécificités

- **Rôle** : publier en lecture seule les fichiers d'une source du gestionnaire de fichiers. Une instance = un site. Détail : `docs/serveurs-web.md`.
- **Aucun socket ici** : tout passe par `ctx.listeners` (cœur, `core/backend/src/listeners/`). Ne jamais importer `http`/`https`/`net` pour écouter.
- **Source** : `ctx.storage.open({ serve: true, node }, ref)` avec `node = instance.satelliteId ?? null` ; le cœur refuse toute source non marquée « Publication web » ou d'un autre nœud. Ne jamais proposer l'écriture. Sur satellite, `ctx.storage` est la lecture locale de l'agent (`satellite/storage-local.js`).
- **Runtime** (`backend/runtime.js`) : un état par instance ; le job `sync` (10 s) est la seule voie d'application de la configuration (+ route `apply`). Une cible qui échoue (port occupé, source injoignable) est un *résultat* `down`/`degraded`, jamais une exception.
- **Chemin d'une requête** (`backend/site.js`) : méthode → HTTPS → IP → débit → décodage unique des segments (`%2f`, `%5c`, NUL, `..` = 400) → auth → dotfiles/motifs → source. Les erreurs de la source sortent en 404/502/503 génériques.
- **Secrets** : mots de passe `scrypt`, jetons SHA-256 (valeur jamais conservée), clé privée TLS chiffrée via `ctx.crypto` (volatile en mémoire sur satellite, qui n'a pas de clé maîtresse). Jamais dans journaux, événements, audit, MCP.
- **Statistiques** : mémoire d'abord, écriture par minute ; visiteurs uniques = empreintes salées ; top IP réservé à l'admin ; l'IA ne reçoit jamais d'IP brute.
- **Tests** : `core/backend/src/web-server.test.js` (vrais sockets, vrai pilote local), `satellite-serve.test.js`, `listeners/listeners.test.js`. HTTPS de test : certificats générés par openssl/`@peculiar/x509`.
- **À ne pas faire** : proposer l'option SSO tant que le service d'identité du cœur n'existe pas ; ajouter un outil MCP qui renvoie ou crée un secret en clair.
- **Cluster** : en placement multi-nœuds, le job `sync` s'exécute sur chaque nœud avec `instance.satelliteId` = ce nœud (le code reste inchangé : `node = instance.satelliteId ?? null`). Statistiques et journaux d'accès portent `node` ; la route `endpoints` sert un répartiteur externe. `source` est marqué `storageSource` : le cœur vérifie qu'elle est disponible sur tous les nœuds du site.
