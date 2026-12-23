# nfs-server (Serveur NFS)

Export NFSv3/TCP ; chaque export = une source du gestionnaire de fichiers. Calqué sur `smb-server` (cycle `sync`, plafonds de source, placement satellite). Détail : `docs/serveur-nfs.md`.

- **Aucun socket ici** : `ctx.listeners.bindTcp` (`<id>` NFS+MOUNT, `<id>:portmap`). Pas de partage de port entre instances.
- **Moteur** (`backend/nfs/`, JS pur, ne connaît ni `ctx` ni le cœur ; codec `xdr.js` propre, ne pas réutiliser celui du client cœur) : traitement **sériel** par connexion. Non pris en charge : SYMLINK, MKNOD, LINK, READLINK, NLM (monter `nolock`), NFSv4, Kerberos, UDP, chmod/chown.
- **Identification** : AUTH_SYS ne prouve **rien**. La frontière réelle = **IP du client**, réévaluée à CHAQUE requête (`runtime.js › authorize`, jamais mise en cache au-delà de la requête ; ne jamais faire confiance à l'uid sans l'IP). Puis `squash` (défaut `root`), mode `guest` (anonyme, lecture seule sauf `allowGuestWrite`) ou `idmap` (uid → compte OlogicOS via `ctx.users.resolve` ; inactif/`serviceOnly` refusé ; inconnu refusé sauf `anonFallback`). Pas de mot de passe NFS (aucune perm `users:credential`).
- **Droit effectif** = `min(export, plafond shareAccess de la source, rôle (viewer = lecture), anonyme)`. Refus sans détail.
- **File handles** (`handles.js`) : chemin ≤ 53 o porté dans le handle (sans état, identique sur tous les nœuds), HMAC lié instance+export+chemin ; forger un handle ne contourne rien (autorisation rejouée).
- **Écriture** : WRITE dans un spool 0600, envoyé au pilote sur COMMIT / écriture stable / inactivité 4 s / rename ; `maxFileMb` (`NFS3ERR_FBIG`) ; verifier aléatoire par démarrage/bascule/échec.
- **Chemins** : noms client via `validName` ; jamais de chemin absolu renvoyé.
- **Runtime** : job `sync` 10 s seule voie ; port occupé/source injoignable = résultat `down`/`degraded` ; changement de politique déconnecte et vide les tampons. Journal `access` (14 j, 1/min par IP+uid+export+résultat), jamais de contenu ; IP réservées aux admins (masquées en MCP).
- **Cluster** : `exports` en `storageSources: true` ; ports 111/2049 privilégiés sur satellite (sinon `-o port=…,mountport=…`).
- **MCP** : `nfs_server_*` lecture seule + `reload_server` (`destructive: false`) ; aucun outil ne renvoie/crée de secret.
- **Tests** : `modules-pro/nfs-server/test/nfs-server-runtime.test.js` (le client NFS du cœur passe la suite `conformance` contre ce serveur).
