# Module `seaweedfs`

Supervision, configuration et installation de SeaweedFS (stockage objet, S3). Détails : `docs/seaweedfs.md`.

- **Supervision** : HTTP maître (`/cluster/status`, `/dir/status`, `/vol/status`), filer (`/buckets/`), ping S3. Job `collect` : santé `ok|degraded|down`, événements sur transition (`runtime.flags`), échantillons dans `mod_seaweedfs_samples`.
- **Configuration** : identités S3, buckets, réplication = `weed shell` via SSH (`shell.js`, cible = `sshTarget`, mode `docker` → `docker exec -i`, `native` → binaire). Les lignes sont construites par `ops.js` après validation regex ; jamais de saisie brute. Mot de passe sudo par stdin uniquement. Croissance/vacuum = API HTTP du maître.
- **Installation** : (a) recette `deploy` du cœur (mono-nœud Docker sur hôte Docker déclaré, instance `deployMode: external`) ; (b) `installer.js` + `plan.js` (SSH, Docker ou systemd, mono-nœud `server` ou cluster master/volume/filer/s3, filer.toml optionnel (magasin PostgreSQL/MongoDB résolu via `ctx.databases`, permission `databases:resolve`, requis pour plusieurs filers), s3.json avec clé admin générée côté serveur et jamais renvoyée).
- **Gestionnaire de fichiers** : permission cœur `storage:provision` → `ctx.storageProvision.createS3Source` (bucket + identité dédiée à moindre privilège + instance `file-manager` privée, accès opérateur/IA fermés).
- **MCP** : le secret d'une identité n'est jamais renvoyé (`seaweedfs_create_identity` → clé d'accès seule).
- **Tests** : `backend/seaweedfs.test.js` (plan, parsing, ops, shell simulés). Non testé sur un vrai cluster : syntaxe `weed shell` (`s3.configure`, `s3.bucket.*`, `volume.configure.replication`) et format de `/vol/status` à valider.
