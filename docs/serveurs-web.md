# Serveur web (`web-server`) et service d'écoute `net:listen`

Catégorie de modules **Serveur** : des modules qui *exposent* un service réseau au lieu de superviser un équipement. Le premier, `web-server`, publie en HTTP/HTTPS les fichiers d'une source du gestionnaire de fichiers. **Une instance = un site.**

## Fonctionnement

- Le module ne crée aucun socket : il enregistre ses sites auprès du **service d'écoute du cœur** (`core/backend/src/listeners/`, `ctx.listeners`, permission `net:listen`).
- Un seul serveur Node par (port, protocole), partagé par tous les sites de ce port. Routage par en-tête `Host` (HTTP) ou **SNI** (HTTPS) : nom exact, puis joker `*.exemple.com`, puis **site par défaut** du port. Un même port peut donc porter plusieurs sites à condition que leurs FQDN diffèrent.
- Conflits refusés à l'enregistrement (codes `HOST_CONFLICT`, `DEFAULT_CONFLICT`, `PORT_PROTOCOL_MISMATCH`, `ADDRESS_MISMATCH`) : un port ne mélange ni HTTP et HTTPS, ni deux adresses d'écoute. Un port occupé par un autre programme n'est pas une exception : le site passe `down` (`PORT_IN_USE`) et le job de santé réessaie toutes les 10 s.
- Le job `sync` (10 s) applique la configuration (rebind si hôtes, ports ou certificat changent, sans couper les autres sites), vide les statistiques et évalue la santé. `POST …/instances/:id/apply` (bouton « Appliquer maintenant », outil `web_server_reload_site`) évite d'attendre.

## Ports autorisés

`OLOGICOS_SERVER_PORT_RANGE` (« min-max », défaut `1-65535`) borne les ports que les modules peuvent ouvrir : les **ports standard** (80, 443, 445…) sont donc autorisés ; ne sont jamais ouverts : le port du cœur, le canal des satellites, SNMP trap, MongoDB, PostgreSQL, MySQL. En Docker, **publiez** les ports voulus (`ports:` de `docker-compose.yml`, p. ex. `"80:80"`, `"443:443"`, `"8080-8090:8080-8090"`) ; l'image donne `CAP_NET_BIND_SERVICE` au binaire `node`, l'utilisateur non-root peut donc ouvrir les ports < 1024. Hors Docker, un port < 1024 exige aussi cette capacité (`setcap cap_net_bind_service+ep $(command -v node)`), ou une redirection de port. En mode PM2, `install.sh` abaisse à la place `net.ipv4.ip_unprivileged_port_start` à 21 (voir `INSTALL.md`). Pour restreindre les modules, fixez une plage plus étroite.

## Sources de fichiers et règle « même nœud »

- Une source n'est visible du serveur web que si elle est marquée **« Publication web »** (`serveAccess: read`) : champ de l'instance `file-manager`, ou colonne dans « Accès aux connecteurs et aux machines SSH » pour les connecteurs système et machines SSH. Défaut : fermé. Lecture seule, jamais d'écriture (appelant `{ serve: true, node }`, `storage/access.js`).
- **Un site n'utilise que les sources de son nœud.** Site sur le maître : instances sans satellite, connecteurs système, machines SSH. Site sur un satellite : uniquement les instances assignées à CE satellite, lues **localement** par l'agent (`satellite/storage-local.js`, résolution par le canal `svc` du maître qui contrôle propriété, permission et droit `serve`). **GridFS** n'est lisible par un satellite que si la source déclare une **MongoDB externe** (`mongoUri`) joignable depuis le satellite ; le GridFS « interne » (base du maître) et Google Drive restent réservés au maître. Aucun relais entre nœuds ; le site satellite continue de servir si le lien maître est coupé (sauf la gestion des comptes, qui vit en base).

## Plusieurs nœuds (cluster)
Un site peut tourner sur plusieurs nœuds (`failover` ou `replicated`, voir `docs/cluster.md`) : chaque nœud ouvre ses propres ports et lit la source **localement**. La source (instance `file-manager`) doit déclarer ces nœuds dans son propre placement (« Disponible sur les nœuds »), sinon `SOURCE_NOT_ON_NODES`. Les points d'entrée par nœud, pour un répartiteur externe, sont à `GET /api/modules/web-server/instances/:id/endpoints`.

## Contenu

Document par défaut (liste ordonnée, `index.html,index.htm`) pour `/` et tout dossier ; sinon **page par défaut du site** (fichier précis) ; sinon listage (si activé) ou 404. Redirection `/dossier` → `/dossier/`. Repli SPA, pages 404/403 personnalisées, dotfiles refusés (sauf `.well-known`), motifs interdits (`private/**`), téléchargement forcé, ETag / Last-Modified / 304, **Range**, compression gzip/brotli à la volée, `Cache-Control` par motif, en-têtes personnalisés, CORS, HSTS, redirection HTTP→HTTPS, taille maximale servie.

## HTTPS

Certificat du **coffre-fort** (emplacement `tls`, type `certificate`) ou saisi, ou **auto-signé** généré par le module (ECDSA P-256, SAN = vos noms, conservé chiffré AES-256-GCM ; sur satellite : en mémoire seulement, régénéré au redémarrage). Alertes d'expiration (`cert_expiring`, seuil en jours), TLS ≥ 1.2.

## Authentification (cumulable)

IP/CIDR (autoriser / refuser) → limitation de débit par IP → authentification → règles de chemin. **Basic** (comptes du site, `scrypt`, temps constant, verrouillage progressif), **jeton d'API** `Authorization: Bearer owsk_…` (haché SHA-256, affiché une seule fois, expiration), **liens signés temporaires** (`?_olsig=`, HMAC lié au chemin), chemins publics exemptés par motif. L'IP cliente vient de `X-Forwarded-For` uniquement derrière un proxy de confiance déclaré. **Compte du portail OlogicOS** (`authSso`, option supplémentaire) : voir ci-dessous.

### Page de connexion (mode formulaire)

`authMode: form` (avec `authBasic`) remplace la boîte Basic du navigateur par une **page de connexion** : 4 modèles intégrés (`minimal`, `card`, `split`, `dark`, FR/EN selon `Accept-Language`, clair/sombre automatique) ou **votre propre page**. Titre, message d'accueil et durée de session (`sessionHours`, 1–720 h, défaut 12) se règlent par site.

- Routes réservées `/_ologicos/login` (GET/POST) et `/_ologicos/logout` (POST), traitées avant l'authentification et jamais servies depuis la source. Un navigateur (`Accept: text/html`) non connecté est redirigé (303) vers `/_ologicos/login?next=…` ; un client API reçoit `401` (sans `WWW-Authenticate: Basic`). Jeton Bearer, lien signé et en-tête Basic restent acceptés.
- Session : cookie `HttpOnly`, `SameSite=Lax` (`__Host-olws` + `Secure` en HTTPS) signé HMAC, **sans état** (fonctionne sur satellite) ; un compte supprimé ou désactivé perd sa session en ≤ 30 s. Jeton CSRF lié à l'IP, `next` limité aux chemins locaux, verrouillage progressif et alerte `auth_failures` identiques au mode Basic.
- **Page personnalisée** : onglet Paramètres → *Accès* → **Télécharger le modèle**, modifiez-le, puis **Téléverser ma page** (≤ 256 Kio) ; **Aperçu** avant d'enregistrer. Variables (échappées HTML) : `{{title}} {{message}} {{error}} {{action}} {{next}} {{csrf}} {{realm}} {{lang}} {{label.username}} {{label.password}} {{label.submit}}`. Obligatoire : `<form method="post" action="{{action}}">` avec les champs `username`, `password` et `csrf` (`{{csrf}}`) ; `next` facultatif. CSP stricte imposée : pas de JavaScript ni de ressource externe (images en `data:`, styles en ligne). Une page invalide met le site en erreur de configuration (`LOGIN_HTML_INVALID`, `LOGIN_HTML_TOO_LARGE`) ; « Vérifier la configuration » la signale avant l'enregistrement.

### Compte du portail OlogicOS (SSO par redirection)

Permission `sso:portal` (`ctx.sso`, service `core/backend/src/sso/`). Le visiteur clique « Se connecter avec OlogicOS » sur la page de connexion du site ; il est renvoyé vers `<portail>/sso` où il s'identifie normalement (**2FA incluse**) ; son mot de passe n'est **jamais** saisi sur le site. Le portail renvoie alors vers `/_ologicos/sso/callback` avec un **ticket à usage unique** (60 s, lié au module, à l'instance et à l'état de la demande) que le site échange contre l'identité du compte.

- Réglages du site : `authSso`, `ssoPortalUrl` (adresse du portail joignable par les visiteurs, préremplie avec l'adresse courante), **comptes** (`ssoUserIds`), **groupes** (`ssoGroups`) et/ou **rôles** (`ssoRoles`) autorisés — au moins un des trois. Un compte suspendu n'entre jamais ; retiré de la liste, suspendu ou supprimé, il perd sa session en ≤ 30 s. Peut être combiné avec les comptes locaux (la page propose alors les deux) ; sans compte local, il n'y a pas de formulaire et `POST /_ologicos/login` répond 404.
- Sécurité : l'état de la demande est signé par le site (origine = l'un de ses FQDN, expiration 10 min) et lié au navigateur par un cookie `olws-sso` (un ticket intercepté est inutilisable ailleurs) ; l'URL de retour vient de cet état signé, jamais d'un paramètre libre ; essais invalides comptés par le verrouillage progressif ; événement d'audit `sso.ticket` côté cœur.
- **Maître seulement** : `ctx.sso` n'existe pas sur un satellite ; un site satellite avec `authSso` est en erreur de configuration `SSO_UNAVAILABLE`. Une page personnalisée doit contenir `{{ssoUrl}}` (lien) ; `{{#local}}…{{/local}}`, `{{#sso}}…{{/sso}}` et `{{#both}}…{{/both}}` affichent un bloc selon les méthodes actives.

## Balises de données (onglet « Modèles & données »)

Avant l'envoi d'une page `.html`/`.htm` (`tplEnabled`, motifs `tplGlobs`, ≤ `tplMaxBytes`), les balises `<ol-…>` connues sont remplacées. Première balise : `<ol-data>`, qui lit une **base attachée** au site (PostgreSQL, MySQL/MariaDB, SQL Server, MongoDB : instances des modules `*-manager`, permission `databases:resolve`, sur un satellite : pont du maître limité aux bases **référencées par une instance du site exécutée sur CE satellite** (`satellite.databaseRefs`), la connexion à la base se faisant depuis le satellite ; identifiants transmis par le tunnel TLS épinglé, gardés en mémoire seulement ; `DB_UNAVAILABLE` si le maître est injoignable) et renvoie les données en JSON dans un bloc inerte (compatible CSP `script-src 'self'`).

```html
<ol-data source="main" table="orders" where="status = :q.status AND customer_id = :q.cid"
         fields="id,total,created_at" order="-created_at" offset="100" limit="20"
         var="orders" default.status="open" />
```
→ `<script type="application/json" id="orders">[…]</script>`. Attributs : `source` (alias de la base ; facultatif s'il n'y en a qu'une), `table` (collection pour MongoDB), `where`, `fields`, `order` (`-champ` = décroissant), `offset` (rang du 1er enregistrement, base 0 : `offset="100" limit="20"` → enregistrements 100 à 119 ; ≤ 100 000), `limit` (≤ plafond de la base), `one="true"` (objet au lieu de tableau), `var` (id du script), `cache` (0–300 s), `default.<param>`. `offset`/`limit` acceptent `:q.<nom>` (pagination pilotée par l'URL).

- **Paramètres** du filtre, toujours *liés* (jamais concaténés) : `:q.<nom>` (query string), `:path.<n>` (segment du chemin, base 1), `:user` (compte authentifié).
- **Filtre `where`** : mini-langage unique (comparaisons, `AND`/`OR`/`NOT`, parenthèses, `IN (…)`, `LIKE`, `IS [NOT] NULL`, littéraux, paramètres) compilé en SQL paramétré ou en filtre MongoDB ; ni SQL libre, ni sous-requête, ni opérateur Mongo.
- **Liste blanche** : une balise ne lit que les tables et colonnes cochées pour la base attachée ; plafonds de lignes (≤ 1000) et de durée (≤ 5 s) ; lecture en transaction `READ ONLY` quand le moteur le permet. Utilisez un compte de base à moindre privilège.
- **Erreur** (table interdite, paramètre manquant, base injoignable…) : `<script … id="x" data-error="CODE">null</script>`, code générique, jamais de détail ni de secret.
- Une page transformée n'a ni ETag, ni `304`, ni `Range` ; `Cache-Control: private, no-store` dès qu'une balise est remplacée. Le JSON est échappé (`<`, `>`, `&`, U+2028/9) : aucune rupture de `</script>` possible.
- **Générateur** : l'onglet propose un formulaire (table, colonnes, conditions, tri, `offset`/`limit`…) qui produit la balise à copier, avec un bouton d'essai (20 lignes max).
- Code : `backend/tags/` (registre extensible `{ nom: render(attrs, rc) }`), `where-dsl.js`, `query-builder.js`, `db-access.js`.

## API REST (onglet « API »)

`apiEnabled` : API REST au-dessus d'une base **dédiée** (liste blanche propre). **Réservée aux sites authentifiés** (`authBasic`/`authToken`/`authSso`, sinon `API_REQUIRES_AUTH`) ; le HTTPS n'est pas exigé (proxy TLS) mais un avertissement signale l'HTTP clair. `publicGlobs` ne peut jamais ouvrir l'API ; un lien signé de fichier non plus.

- **Endpoints explicites** (`apiEndpoints`) : `{ id, op: list|get|insert|update|delete, method, path (/orders/:id), table, where, fields, order, maxLimit, body[], summary }`. Seul ce qui est déclaré existe. `list` accepte `?offset=` et `?limit=` ; réponses `{ data, meta }`, `{ error: CODE }`.
- **Écriture** : corps JSON ≤ `apiBodyMaxBytes`, champs limités à `body` (valeurs scalaires seulement) ; `update`/`delete` **doivent épingler la clé unique** de la table dans `where` (`id = :path.id`) → une seule ligne ; `insert` → `201`. Défense CSRF : `Content-Type: application/json` obligatoire et, hors jeton Bearer, en-tête `X-Requested-With`. Événement `web-server.api_write` (sans valeurs).
- **OpenAPI/Swagger** (`apiDocs`) : `{préfixe}/openapi.json` (OpenAPI 3.1 générée, sans hôte ni secret) et `{préfixe}/docs` (Swagger UI embarqué `swagger-ui-dist`, CSP `script-src 'self'`), derrière la même authentification.
- Limite par IP : `apiRateLimitPerMin`. Code : `backend/api.js`, `openapi.js`, `data-config.js`.

## Statistiques

Compteurs mémoire O(1) par requête, écrits par minute (`mod_web-server_stats`, 30 j) ; journal d'accès (`mod_web-server_access`, 14 j, sans en-tête ni jeton). `GET /api/modules/web-server/instances/:id/stats?range=1h|24h|7d|30d`, onglet **Trafic** (requêtes, octets, codes, p50/p95/p99, visiteurs uniques approximatifs par empreinte salée, top fichiers/chemins, top IP **admin seulement**, export CSV), widget, événement `web-server.stats`, outil MCP `web_server_get_stats` (sans IP). Collections lisibles par `metrics:read` (rapports, graphiques).

## Alertes et outils MCP

Alertes : `site_down`, `bind_failed`, `source_unreachable`, `cert_expiring` (jours), `cert_expired`, `auth_failures`, `error_rate_high` (% de 5xx). Outils : `web_server_get_status`, `_get_stats`, `_check_config`, `_tail_access_log`, `_list_api_tokens` (lecture seule) ; `_reload_site` (`destructive:false`), `_generate_self_signed` (`destructive:true`). Aucun outil ne crée ni ne révèle de jeton : un secret ne transite jamais par le chat.

## Écrire un autre module « serveur » (FTP, TFTP…)

`permissions: ["net:listen"]` + `category: "server"`, un handler par protocole : `ctx.listeners.bind` (HTTP/HTTPS) ou `ctx.listeners.bindTcp` (TCP brut, un seul propriétaire par port) ou `ctx.listeners.bindUdp` (UDP, un seul propriétaire par port ; le handler reçoit `(datagramme, rinfo, { clientIp, send, openSession })` et `openSession()` ouvre un socket éphémère lié à un pair, plafonné — voir `docs/serveur-tftp.md`), `ctx.storage.open({ serve: true, node }, ref)` pour le contenu en lecture seule — ou `{ share: true, node }` si le module doit aussi écrire (plafond `shareAccess` de la source) — et le même tampon de statistiques. Exemple complet avec écriture : `smb-server` (`docs/serveur-smb.md`).
