# Module `wordpress` — spécificités

Supervision et gestion de sites WordPress via l'API REST native (`<baseUrl>/wp-json/wp/v2/`), multi-instance.

- **Auth** : Basic Auth (`username` + `appPassword`, Application Password WordPress) via `ctx.connectors.rest` (`auth: { type: 'basic' }`). Seul `appPassword` est `encrypted` ; il n'est jamais renvoyé, journalisé ni émis dans un événement. Un secret stocké n'est pas réutilisé par `/test-connection` si l'URL ou l'utilisateur change.
- **URL** (`client.js` `normalizeBaseUrl`) : http(s) uniquement, sans identifiants, IP privées permises (LAN) ; le connecteur ne suit aucune redirection.
- **Erreurs** : codes bornés (`AUTH`, `FORBIDDEN`, `NOT_FOUND`, `REST_DISABLED`, `TIMEOUT`, `UNREACHABLE`, `TLS`, `BAD_JSON`, `http_<n>`). Un échec d'authentification WordPress est renvoyé en HTTP **502** (jamais 401 : le front l'interpréterait comme une session expirée).
- **Compteurs** : `per_page=1` + en-tête `X-WP-Total` (aucun téléchargement de liste).
- **IA** : `wordpress_create_draft` n'expose pas `status` (toujours `draft`). `wordpress_moderate_comment` accepte `approve|hold|spam|trash`. Les mutations (HTTP et MCP) sont auditées (`wordpress.action`, collection `actions`).
- **Routes** : `/api/modules/wordpress/instances/:id/{latest,refresh,test,overview,posts,pages,media,comments,plugins/*}` et `POST /test-connection` (formulaire).
- Test : `modules-homelab/wordpress/test/wordpress.test.js`, `ui/wordpress.test.tsx`.
