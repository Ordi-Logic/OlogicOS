# Serveur web (`web-server`) et service d'écoute `net:listen`

Catégorie de modules **Serveur** : des modules qui *exposent* un service réseau au lieu de superviser un équipement. Le premier, `web-server`, publie en HTTP/HTTPS les fichiers d'une source du gestionnaire de fichiers. **Une instance = un site.**

## Fonctionnement

- Le module ne crée aucun socket : il enregistre ses sites auprès du **service d'écoute du cœur** (`core/backend/src/listeners/`, `ctx.listeners`, permission `net:listen`).
- Un seul serveur Node par (port, protocole), partagé par tous les sites de ce port. Routage par en-tête `Host` (HTTP) ou **SNI** (HTTPS) : nom exact, puis joker `*.exemple.com`, puis **site par défaut** du port. Un même port peut donc porter plusieurs sites à condition que leurs FQDN diffèrent.
- Conflits refusés à l'enregistrement (codes `HOST_CONFLICT`, `DEFAULT_CONFLICT`, `PORT_PROTOCOL_MISMATCH`, `ADDRESS_MISMATCH`) : un port ne mélange ni HTTP et HTTPS, ni deux adresses d'écoute. Un port occupé par un autre programme n'est pas une exception : le site passe `down` (`PORT_IN_USE`) et le job de santé réessaie toutes les 10 s.
- Le job `sync` (10 s) applique la configuration (rebind si hôtes, ports ou certificat changent, sans couper les autres sites), vide les statistiques et évalue la santé. `POST …/instances/:id/apply` (bouton « Appliquer maintenant », outil `web_server_reload_site`) évite d'attendre.

## Ports autorisés

`OLOGICOS_SERVER_PORT_RANGE` (« min-max », défaut `1024-65535`) borne les ports que les modules peuvent ouvrir ; ne sont jamais ouverts : le port du cœur, SNMP trap, MongoDB, PostgreSQL, MySQL. En Docker, **publiez** les ports voulus (`ports:` de `docker-compose.yml`, p. ex. `"8080-8090:8080-8090"`) ; sous 1024, accordez `CAP_NET_BIND_SERVICE` ou redirigez le port.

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

IP/CIDR (autoriser / refuser) → limitation de débit par IP → authentification → règles de chemin. **Basic** (comptes du site, `scrypt`, temps constant, verrouillage progressif), **jeton d'API** `Authorization: Bearer owsk_…` (haché SHA-256, affiché une seule fois, expiration), **liens signés temporaires** (`?_olsig=`, HMAC lié au chemin), chemins publics exemptés par motif. L'IP cliente vient de `X-Forwarded-For` uniquement derrière un proxy de confiance déclaré. *Non livré :* connexion par comptes OlogicOS (SSO) — nécessite un service d'identité du cœur, voir TODO.

## Statistiques

Compteurs mémoire O(1) par requête, écrits par minute (`mod_web-server_stats`, 30 j) ; journal d'accès (`mod_web-server_access`, 14 j, sans en-tête ni jeton). `GET /api/modules/web-server/instances/:id/stats?range=1h|24h|7d|30d`, onglet **Trafic** (requêtes, octets, codes, p50/p95/p99, visiteurs uniques approximatifs par empreinte salée, top fichiers/chemins, top IP **admin seulement**, export CSV), widget, événement `web-server.stats`, outil MCP `web_server_get_stats` (sans IP). Collections lisibles par `metrics:read` (rapports, graphiques).

## Alertes et outils MCP

Alertes : `site_down`, `bind_failed`, `source_unreachable`, `cert_expiring` (jours), `cert_expired`, `auth_failures`, `error_rate_high` (% de 5xx). Outils : `web_server_get_status`, `_get_stats`, `_check_config`, `_tail_access_log`, `_list_api_tokens` (lecture seule) ; `_reload_site` (`destructive:false`), `_generate_self_signed` (`destructive:true`). Aucun outil ne crée ni ne révèle de jeton : un secret ne transite jamais par le chat.

## Écrire un autre module « serveur » (FTP, TFTP…)

`permissions: ["net:listen"]` + `category: "server"`, un handler par protocole sur `ctx.listeners.bind` (HTTP/HTTPS aujourd'hui ; un listener TCP/UDP brut sera ajouté au service d'écoute le moment venu), `ctx.storage.open({ serve: true, node }, ref)` pour le contenu, et le même tampon de statistiques.
