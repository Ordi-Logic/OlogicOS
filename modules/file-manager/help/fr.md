## À quoi sert ce module
Le **Gestionnaire de fichiers** parcourt et transfère des fichiers entre stockages : dossiers locaux, SFTP, FTP/FTPS, SMB, NFS, WebDAV, S3, GridFS, Google Drive, connecteurs du système et machines SSH. Il est réservé aux administrateurs et aux opérateurs.

## Mise en route
1. **Ajouter un stockage**, choisissez son type et remplissez les champs.
2. **Tester la connexion**, puis enregistrez.
3. Cliquez le stockage à gauche pour parcourir ses fichiers.

## Fonctionnalités
### Panneaux
- La liste de gauche regroupe les projets des modules, vos stockages, les connecteurs du système et les machines SSH.
- **Ouvrir un second panneau** pour travailler entre deux stockages.
- Filtre, sélection multiple et fil d'Ariane.

### Actions
Nouveau dossier, téléverser, télécharger, renommer, copier, déplacer, effacer. Les fichiers texte s'ouvrent dans l'Éditeur de fichiers.

Sur téléphone, un toucher sur le nom d'un fichier l'ouvre (ou le télécharge).

### Transferts
Les copies et déplacements s'exécutent en tâche de fond. En cas de fichier existant : **Garder les deux**, **Ignorer** ou **Écraser**.

### Accès (administrateur)
Le bouton **Accès** ouvre les connecteurs du système et les machines SSH aux opérateurs, à l'IA ou à la publication web. L'IA n'a jamais plus de droits que la personne qui l'utilise.

### Widget
Nombre de stockages et transferts en cours.

## Configuration
Les champs affichés dépendent du **Type de stockage**.

| Type | Champs principaux | Remarque |
| --- | --- | --- |
| Dossier local | Dossier racine | Dossier du serveur ou volume monté ; les dossiers de l'application sont refusés. |
| SFTP | Hôte, utilisateur, mot de passe ou clé | Épinglez l'empreinte de la clé d'hôte. |
| FTP / FTPS | Hôte, chiffrement, identifiants | Certificat auto-signé à accepter explicitement. |
| SMB | Hôte, partage, domaine | Nécessite `smbclient` sur le serveur. |
| NFS (v3) | Chemin de l'export, UID, GID | Pas de NFSv4 seul ni de Kerberos. |
| WebDAV | Point d'accès (URL) | URL complète du dossier racine. |
| S3 | Bucket, clés, région | Point d'accès vide pour AWS ; adressage par chemin pour MinIO. |
| GridFS | URI MongoDB, base, bucket | |
| Google Drive | Clé JSON du compte de service, ID du dossier | Partagez le dossier avec ce compte. |

Les droits **Accès des opérateurs** et **Accès de l'IA** sont à *Aucun* par défaut. **Publication web** et **Serveurs de fichiers** autorisent les modules serveurs à utiliser ce stockage. Les secrets sont chiffrés ; laissez le champ vide pour conserver la valeur.

## Dépannage
- **Authentification refusée** : revoyez le compte et le mot de passe ou la clé.
- **Cible refusée** : hôte interdit, ou la clé d'hôte ne correspond plus à l'empreinte.
- **Certificat TLS refusé** : installez un certificat valide ou acceptez l'auto-signé.
- **Liste vide** : un administrateur doit vous ouvrir un accès.
