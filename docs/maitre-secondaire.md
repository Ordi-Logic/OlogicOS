# Maître secondaire (édition Enterprise)

Un **maître secondaire** est un satellite qui possède aussi toutes les fonctions du maître principal. Il porte des services comme n'importe quel satellite, son interface est accessible en tout temps, et il prend le relais si le maître tombe. Les autres satellites connaissent l'adresse de tous les maîtres et s'y reconnectent seuls.

Fonctionnalités de licence : `satellites` et `cluster`. Elles sont exigées pour **désigner** un maître secondaire ; une licence expirée n'empêche jamais un relais déjà configuré.

## Prérequis
- **MongoDB doit survivre à la panne du maître** : replica set d'au moins trois membres, ou base sur une autre machine. Sans base joignable, aucun maître n'est actif. Une base installée sur la machine du maître tombe avec lui.
- **Node.js 22.15 ou plus récent** sur le maître secondaire (`install.sh` le vérifie).
- **Même version** d'OlogicOS sur tous les maîtres.
- **Une autre machine** que celle du maître principal, avec deux ports ouverts : l'interface (3000) et le canal des satellites (3001).
- Sur le maître principal, `OLOGICOS_SATELLITE_PUBLIC_HOST` : nom ou adresse que les satellites et les secondaires peuvent joindre. **Changer cette valeur peut changer l'empreinte du certificat** : faites-le avant de déployer les satellites.
- Une machine **de confiance** : elle détient la clé maître et l'accès à la base.

## Mise en place
1. *Paramètres système → Satellites → Ajouter un satellite*, cochez « Cette machine pourra devenir maître secondaire », puis lancez la commande affichée sur la machine :
   ```bash
   sudo bash install.sh --mode systemd --role secondary --master-url https://maitre.example.com:3001 --master-fingerprint sha256:… --enroll-token olenr_… -y
   ```
   En Docker : `docker compose -f docker-compose.satellite.yml -f docker-compose.secondary.yml up -d --build`.
   **Sans rien taper sur la machine** : *Déployer sur un hôte*, choisissez un hôte Linux déjà déclaré (SSH) et cochez la même case. Même script, exécuté à distance (20 min au plus). Node.js 22.15+ doit déjà être présent, sauf en mode Docker. La version installée est la release de même numéro que le maître : elle doit donc être publiée et connaître ce rôle.
2. Une fois le satellite « En ligne », bouton **Désigner maître secondaire** :
   - *Adresse du canal* : vue par les autres satellites (défaut : adresse détectée, port 3001) ;
   - *Priorité* : 1 prend le relais en premier ;
   - *URI MongoDB depuis cette machine* : obligatoire si celle du maître est locale (`127.0.0.1`, `mongodb` en Docker). Le satellite vérifie qu'elle mène bien à la même base avant que la désignation soit enregistrée.
3. Le bloc **Maîtres** indique « En veille, prêt ». Ouvrez `http://<secondaire>:3000` : c'est la même console.

### Convertir un satellite existant
Un satellite ordinaire (`--role satellite`) refuse la désignation (`NOT_MASTER_CAPABLE`) : il n'a pas l'interface web. Bouton **Convertir en maître secondaire** (*Satellites*), sur un satellite en ligne et à la même version que le maître :
- **Par SSH** : choisissez l'hôte Linux déclaré qui le porte. Le maître y exécute `install.sh --convert-secondary` (root ou `sudo` sans mot de passe).
- **À la main** : la même fenêtre donne la commande, sans secret, à lancer sur la machine. Installation hors de `/opt/ologicos` : ajoutez `--dir`.

La machine est identifiée avant toute modification. L'application est préparée pendant que le satellite tourne, puis basculée (coupure brève). Identité, données, modules et instances sont conservés. Sans reconnexion au maître, l'installation précédente est rétablie. Il reste ensuite à **désigner** le satellite.

- Prérequis : ports de l'interface et 3001 libres, 2 Go de disque, et Node.js 22.15+ pour systemd et PM2 (jamais mis à jour par la conversion).
- Docker Compose : le maître renvoie ensuite les modules optionnels ; ils sont absents quelques minutes. Un `network_mode: host` ajouté à la main est incompatible avec les ports publiés.
- Non convertible (`CONVERT_UNSUPPORTED`) : Windows, et conteneur déployé depuis la console vers un hôte **Docker**. Ce déploiement n'installe que des satellites ordinaires (`SECONDARY_SSH_ONLY`).

Reportez sur le secondaire les réglages d'environnement du maître qui comptent pour vous : `COOKIE_SECURE`, `TRUST_PROXY`, `CORS_ORIGINS`, `MCP_*`. Ils ne sont pas transmis.

## Fonctionnement
| Situation | Principal | Secondaire |
|---|---|---|
| Normale | actif | en veille : sert l'interface, relaie tout au maître actif, exécute ses services |
| Panne du principal | arrêté | actif |
| Principal revenu | en veille, accessible | actif, jusqu'à « Rendre la main » |

- **Un seul maître actif** : il détient un bail dans MongoDB (30 s, renouvelé toutes les 5 s, à l'heure du serveur MongoDB). Un maître qui n'arrive plus à le renouveler se retire de lui-même après 25 s, donc avant qu'un autre puisse le prendre.
- **Accès par le secondaire** : `/api`, `/mcp` et le temps réel passent par le canal TLS 3001 du maître actif, avec une signature propre au nœud. Droits, 2FA et audit sont appliqués par le maître actif, avec l'adresse réelle du navigateur.
- **Services du secondaire** : ils ne s'arrêtent pas pendant une bascule. Les instances exécutées « sur le maître » suivent le maître actif ; leurs ports et leurs fichiers locaux ne sont pas transportés.
- **Redémarrage ou mise à jour du maître** : il reprend son propre bail, sans bascule tant que l'arrêt reste court.
- **Sans maître secondaire désigné**, rien ne change : le bail ne bloque jamais le démarrage.

### Durée de la coupure
Mesuré sur un banc à trois processus, durées par défaut, arrêt brutal du principal (`kill -9`) :
- maître secondaire actif après environ **30 s** (l'expiration du bail) ;
- satellites reconnectés après environ **40 s** ;
- simple redémarrage du principal : quelques secondes, sans bascule.

Avec plusieurs secondaires, le suivant attend 8 s de plus par rang. Pendant la bascule, l'interface affiche « Bascule en cours » et reprend sans nouvelle connexion ; les sessions en direct (terminaux, transferts) sont coupées.

### Rendre la main
Manuel par défaut : bouton **Rendre la main** en face du maître principal. Option « Rendre la main automatiquement » : le principal redevient actif après être resté prêt pendant le délai choisi (5 min par défaut).

## Une seule adresse pour les utilisateurs
Chaque maître a sa propre adresse. Pour une adresse unique, placez un répartiteur devant :
- `GET /api/health` : `200` sur tout maître en marche (`status: ok` ou `standby`) ; tous peuvent servir l'interface ;
- `GET /api/health/active` : `200` sur le maître actif seulement, `503` ailleurs. À préférer : une étape de moins.

HAProxy :
```
backend ologicos
  option httpchk GET /api/health/active
  server principal  10.0.0.1:3000 check inter 3s fall 2
  server secondaire 10.0.0.2:3000 check inter 3s fall 2
```
Traefik (fournisseur fichier) :
```yaml
http:
  services:
    ologicos:
      loadBalancer:
        healthCheck: { path: /api/health/active, interval: 5s, timeout: 3s }
        servers: [{ url: "http://10.0.0.1:3000" }, { url: "http://10.0.0.2:3000" }]
```
Renseignez `TRUST_PROXY` sur **chaque** maître pour conserver l'adresse du client. **OIDC** : déclarez l'URL de retour de chaque adresse chez le fournisseur, ou une seule si vous utilisez un répartiteur.

## Sécurité
- Les clés partagées (clé maître, secret JWT, URI MongoDB) ne passent que par le canal TLS épinglé et sont écrites dans `${DATA_DIR}/secrets/secondary.json` (0600). Elles n'apparaissent ni dans l'API, ni dans l'audit, ni dans les journaux.
- Après une rotation de la clé maître (`npm run crypto:rotate`) et le redémarrage du principal, la nouvelle configuration est renvoyée au secondaire. Un secondaire dont les clés diffèrent n'est jamais « prêt » (`KEY_MISMATCH`).
- **Retirer le rôle** ou **révoquer** le satellite efface ses clés (à sa prochaine connexion s'il est hors ligne). La machine les a détenues : renouvelez ensuite la clé maître.
- Sur un secondaire, les ports de l'interface et du canal sont interdits aux modules.

## Mises à jour
Le secondaire se met à jour **comme un satellite** (bouton *Mettre à jour* ou cascade), interface comprise. Quand il est le maître actif, la mise à jour et le catalogue de modules de la console sont désactivés (`SECONDARY_NODE`) : rendez d'abord la main au principal. Il reçoit tous les modules du maître, pas seulement ceux qui peuvent être délégués ; un module manquant n'empêche pas le relais, mais il est signalé.

## API, MCP, événements
- `GET /api/system/masters` · `PUT|DELETE /api/system/satellites/:id/master-role` · `POST /api/system/masters/promote` · `PATCH /api/system/masters/settings` (`failback`, `failbackDelaySeconds`). Admin, audités.
- `GET /api/node` (public) : rôle et état du nœud qui répond, sans nom ni adresse.
- `POST /api/system/satellites/:id/convert` (`target`, `port`, `confirm`) · `GET /api/system/satellites/:id/convert-command?port=`. Admin, licences `satellites` et `cluster`. Événements `core.satellite.converted` / `core.satellite.convert_failed`.
- MCP : `core_list_masters` (`readOnly`), `core_promote_master` (`destructive`, admin).
- Événements : `core.master.failover`, `core.master.failback`, `core.master.standby_not_ready`, `core.master.standby_ready`.

## Limites
- MongoDB indisponible : aucun maître actif. Un maître qui joint la base mais plus ses satellites garde le rôle : promouvez le secondaire à la main.
- Un seul processus sur le secondaire : s'il plante ou redémarre, ses propres services s'arrêtent aussi un instant.
- Un service du secondaire et un service exécuté « sur le maître » ne peuvent pas utiliser le même port : ils se retrouvent sur la même machine après une bascule.
- Les fichiers locaux du principal (gestionnaire de fichiers « local », sauvegardes sur disque) ne sont pas répliqués.

## Code
`cluster/master-lease.js` (bail), `cluster/master-node.js` (états), `cluster/master-relay.js` et `cluster/standby-server.js` (veille), `satellite/secondary.js` (processus unique), `satellites/masters.js` (administration), `module-loader/scope.js` (un exemplaire des modules par rôle dans le processus). Test de bout en bout à trois processus : `TEST_MONGO_URI=mongodb://hôte:27017 node --test src/cluster/master-ha.test.js` (dans `core/backend`).
