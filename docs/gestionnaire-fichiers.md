# Gestionnaire de fichiers

Parcourir et gérer les fichiers de plusieurs stockages depuis OlogicOS, et les transférer de l'un à l'autre.

## Les sources

| Source | D'où elle vient | Référence | Droits opérateur / IA |
|---|---|---|---|
| Stockages du module | Ajoutés dans le gestionnaire (une instance par stockage) | `file-manager:<instanceId>` | Réglés dans le formulaire du stockage |
| Connecteurs du système | Paramètres système → Connecteurs & Intégrations | `system:<integrationId>` | Réglés par un admin dans le gestionnaire (`/api/system/storage/access`) |
| Machines SSH | Instances Bastion / Linux Host déjà configurées, en SFTP | `ssh:<instanceId>` | Idem |
| Projets des modules | Dossiers montés par un module (ex. Node.js / PM2, projet par projet) | `mount:<module>:<instanceId>:<id>` | Réglés par un admin dans le gestionnaire ; jamais publiés ni partagés |

Les stockages ajoutés dans le module lui appartiennent : ils n'apparaissent pas dans les connecteurs du système. En tant qu'instances, ils comptent dans le quota de la licence.

## Types pris en charge

| Type | Édition | Remarques |
|---|---|---|
| Dossier local | Community | Chemin absolu ; toute racine qui recoupe `DATA_DIR` est refusée. |
| FTP / FTPS | Community | TLS explicite, implicite ou aucun (mot de passe en clair). |
| SMB | Community | Nécessite `smbclient` sur le serveur (inclus dans l'image Docker). Les noms contenant `; " * ? < > \| : \` sont refusés. Les fichiers passent par un fichier temporaire sur le serveur OlogicOS. |
| NFS v3 | Community | Client intégré, aucun montage. `AUTH_SYS` avec UID/GID configurables. Pas de NFSv4 seul ni de Kerberos ; l'export doit accepter un port source non privilégié (`insecure`). |
| WebDAV | Community | Nextcloud, ownCloud, NAS… URL complète du dossier racine. |
| GridFS | Community | Les dossiers sont déduits des noms de fichiers. |
| SFTP | Pro (`integrations-pro`) | Mot de passe, clé privée ou coffre-fort ; empreinte de clé d'hôte optionnelle. |
| S3 | Pro (`integrations-pro`) | AWS ou compatible (MinIO…). Renommer = copier puis effacer. |
| Google Drive | Pro (`integrations-pro`) | Compte de service : clé JSON + ID du dossier racine, partagé avec ce compte. Pour écrire, le dossier doit être dans un Drive partagé. Disponible comme stockage du module ou connecteur du système. |

## Droits

- Un **admin** a tous les droits.
- Un **opérateur** a, sur chaque stockage, `aucun` (défaut), `lecture` ou `écriture`.
- Un **viewer** n'a pas accès.
- L'**IA** a son propre niveau par stockage (`aucun` par défaut), plafonné par le droit de la personne pour qui elle agit. Les outils qui modifient des fichiers passent en plus par la validation humaine du Co-Pilote.

L'outil cœur `core_storage_list_files` obéit au même droit IA.

## Utilisation

- Une connexion occupe toute la fenêtre. Le bouton **Split** ouvre un second panneau, avec sa propre source.
- « Copier vers… » et « Déplacer vers… » fonctionnent avec ou sans split, y compris entre deux stockages de types différents.
- Les transferts tournent sur le serveur : fermer la fenêtre ne les arrête pas. En cas de conflit : ignorer, écraser ou garder les deux.
- Lors d'un déplacement entre stockages, la source n'est effacée qu'après vérification de la copie.

## Outils MCP

Mêmes arguments (`storage`, `path`) pour tous les types.

- Lecture seule : `file_manager_list_storages`, `_list`, `_stat`, `_search`, `_read_text` (256 Ko max), `_transfer_status`
- Destructifs (approbation) : `_mkdir`, `_write_text`, `_rename`, `_copy`, `_move`, `_delete`

## Pour les développeurs de modules

Déclarer la permission `storage:access` donne `ctx.storage` :

```js
const fs = await ctx.storage.open({ role: req.currentUser.role }, 'file-manager:abc', { write: true });
try {
  const entries = await fs.listAll('rapports');
  await fs.write('rapports/decembre.pdf', stream, { size, overwrite: false });
} finally {
  await fs.close();
}
```

- L'appelant est obligatoire : `{ role }` pour un utilisateur, `{ role, ai: true }` pour une action de l'IA.
- Opérations : `list`, `listAll`, `walk`, `stat`, `read`, `write`, `mkdir`, `rename`, `remove(path, { recursive })`, `search`, `close` ; `ctx.storage.transfer(src, srcPath, dst, dstPath, options)` entre deux handles.
- Chemins relatifs à la racine du stockage, séparés par `/`, sans `..`.
- Les erreurs portent un code générique (`NOT_FOUND`, `EXISTS`, `READ_ONLY`, `AUTH`, `TIMEOUT`…), jamais le message du serveur distant.

Pour exposer les instances d'un autre module comme sources de fichiers, déclarer `federation.files` dans son manifeste (voir `modules/file-manager/module.json`).

Pour monter des dossiers qui ne sont accessibles qu'à travers le module (cible distante, conteneur), déclarer la permission `storage:mount` et appeler `ctx.storageMounts?.register({ list(instanceId) → [{ id, name }], open(instanceId, id) → pilote })`. `list` ne doit lire que la base (elle est appelée à chaque accès) ; `id` identifie le montage et porte ses droits. Le pilote suit le contrat ci-dessous et la suite `conformance.js`. Absent sur un satellite.

## Ajouter un type de stockage

1. Écrire le pilote dans `core/backend/src/storage/drivers/` et l'enregistrer dans `drivers/index.js`. Il n'implémente que les primitives (`list`, `stat`, `read`, `write`, `mkdir`, `rename`, `remove` d'un fichier ou d'un dossier vide, `close`) ; récursion, droits, conflits et recherche sont dans le service.
2. Le faire passer la suite commune `storage/conformance.js`.
3. Ajouter le type au manifeste du module, à `TRANSPORTS` dans `ui/Settings.tsx` et aux locales FR/EN.

## Publication web

Chaque source peut être marquée **« Publication web »** (`serveAccess: read`, champ de l'instance ; colonne dédiée pour les connecteurs système et machines SSH). Seules ces sources sont visibles du module `web-server`, en lecture seule, et uniquement depuis leur propre nœud (maître ou satellite). Voir `docs/serveurs-web.md`.

Les stockages ajoutés dans le module (instances `file-manager`) portent aussi un plafond **« Serveurs de fichiers »** (`shareAccess` : `none` par défaut, `read`, `write`) et une liste **« Serveurs autorisés »** (`shareModules`, ids séparés par des virgules ; menu déroulant + pastilles dans l'interface) : seuls les modules serveurs choisis (`smb-server`, `ftp-server`…, ceux qui déclarent `federation.shareClient: true`) peuvent partager cette source, au plus au niveau du plafond, depuis leur propre nœud. Une instance créée avant ce champ (clé absente) reste partagée avec tous ; une liste vide = aucun serveur. Le cœur identifie lui-même le module appelant (`caller.by`). Ni les connecteurs système ni les machines SSH ne sont partageables. Voir `docs/serveur-smb.md`.
