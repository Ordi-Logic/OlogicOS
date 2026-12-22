# Module SeaweedFS

Supervise, configure et installe un cluster [SeaweedFS](https://github.com/seaweedfs/seaweedfs) (S3 inclus). Outils MCP `seaweedfs_*` pour le Co-Pilote.

## Instance
`masterUrl` (obligatoire), `filerUrl`, `s3Endpoint`, seuils de capacité. Pour configurer (identités, buckets, réplication) il faut en plus **`deployMode`** (`docker` : `docker exec` dans `containerName` ; `native` : binaire `weedPath`) et **`sshTarget`** (identifiant d'une cible SSH Linux déclarée). En mode `external` : supervision et actions HTTP seulement (croissance, vacuum).

## Installation
- **Recette cœur** (bouton *Déployer* des Instances) : mono-nœud Docker sur un hôte Docker déclaré (`weed server -filer -s3`). L'instance est créée en `external`.
- **Onglet Installation / `seaweedfs_install`** (admin) : machines Linux déclarées en SSH, root ou `sudo`. Topologies : **mono-nœud** (`server`) ou **cluster** (1/3/5 `master`, ≥1 `volume`, `filer`, `s3` éventuels, un même rôle peut être placé sur **plusieurs machines**, mais une seule fois par machine), en **Docker** (réseau hôte, `chrislusf/seaweedfs:<version>`) ou **natif** (binaire GitHub, unité systemd, utilisateur `seaweedfs`). Une clé administrateur S3 est générée et écrite dans `/etc/seaweedfs/s3.json` ; elle n'est jamais renvoyée ni journalisée. Aucune désinstallation automatique ; le binaire natif n'est pas vérifié par somme de contrôle (HTTPS GitHub seulement).
- Codes d'échec : `SUDO_REQUIRED`, `DOCKER_MISSING`, `ALREADY_DEPLOYED`, `PORT_IN_USE`, `UNSUPPORTED_ARCH`, `SYSTEMD_MISSING`, `CURL_MISSING`, `READY_TIMEOUT`, `SSH_UNREACHABLE`.

### Plusieurs filers / passerelles S3 et magasin de métadonnées
- Chaque filer garde par défaut ses métadonnées en **LevelDB local** : deux filers auraient deux espaces de noms distincts. Pour plusieurs filers l'installation **exige** un magasin partagé (`FILER_STORE_REQUIRED`), choisi parmi les **instances OlogicOS** PostgreSQL (`postgres-manager`) ou MongoDB (`mongodb-manager`) : `filerStore: { instanceId, database }` (onglet Installation, ou `seaweedfs_install`).
- Les identifiants sont lus **côté serveur** par la permission cœur `databases:resolve` (`ctx.databases`, modules déclarant `federation.database`) ; ils ne sont jamais renvoyés au navigateur ni à l'IA, ni journalisés. Ils sont écrits dans `/etc/seaweedfs/filer.toml` sur les machines du filer (Docker : `--user 0:0`, mode 600 ; natif : `root:seaweedfs`, mode 640).
- PostgreSQL : la base (défaut `seaweedfs`) doit **déjà exister** ; SeaweedFS y crée ses tables. Les modes TLS `prefer`/`allow` de l'instance sont traités comme `require` (pas de repli silencieux sans TLS). MongoDB : la base est créée à la demande.
- Chaque passerelle S3 cible le filer de sa propre machine, sinon le premier de la liste. L'instance OlogicOS créée ne référence que le premier filer et la première passerelle S3 ; il n'y a pas de répartiteur de charge.
- Les clés `filer.toml` (`[postgres2]`, `[mongodb]`) sont écrites de mémoire : à valider avec `weed scaffold -config=filer` sur un vrai cluster.

## Gestionnaire de fichiers
*Buckets → Ajouter au gestionnaire de fichiers* (ou `seaweedfs_create_file_manager_source`) crée le bucket au besoin, une identité `olo-<bucket>` limitée à ce bucket (lecture seule par défaut) et une instance `file-manager` S3 **privée** (accès opérateur/IA/partage à `none`). Permission cœur `storage:provision` (voir `.claude/rules/module-permissions.md`).

## Limites v1
Pas de rotation de clé, ni de quotas de bucket. Les commandes `weed shell` et les formats HTTP n'ont pas été éprouvés sur un vrai cluster.
