# Sauvegarde et restauration complètes

Une archive chiffrée unique (`ologicos-AAAAMMJJ-HHMMSS.olbk`) contient de quoi reconstruire une installation sur une machine neuve. Disponible dans toutes les éditions.

## Contenu

| Inclus | Exclu |
| --- | --- |
| Toutes les collections MongoDB de la base (cœur, modules, GridFS), avec index et validateurs | Sessions et jetons temporaires, bail de maître |
| Clé maître, identifiant de clé et anciennes clés (issues de `keys.json` **ou** de l'environnement) | `JWT_SECRET`, `.env`, `runtime.json` (URI Mongo) |
| `data/modules-lock.json`, certificat TLS des satellites | Code, fichiers locaux du gestionnaire de fichiers, autres fichiers sur disque |

## Planifier

**Paramètres système ▸ Sauvegarde et restauration** : destination (tout stockage en écriture : connecteur S3, SFTP, Drive, partage réseau…), dossier, fréquence, nombre d'archives conservées, phrase de passe (12 caractères minimum).

- **Notez la phrase de passe hors d'OlogicOS.** Elle est conservée chiffrée pour les envois planifiés, mais sans elle aucune archive ne se restaure.
- Choisissez une destination hors de la machine, et **un dossier par installation** : la rétention supprime les archives les plus anciennes du dossier.
- Après chaque envoi, l'archive est relue depuis la destination et déchiffrée en entier. La rétention ne s'applique qu'ensuite.
- Un échec est réessayé après une heure. Les événements `core.backup.failed` et `core.backup.stale` (aucune réussite depuis deux intervalles) sont critiques : ils suivent la notification globale si elle est activée.
- Seul le maître actif sauvegarde.

**Télécharger une archive** crée une copie immédiate avec une phrase de passe au choix, sans destination.

## Restaurer

1. Installez une version d'OlogicOS **égale ou plus récente** que celle de l'archive, avec une base vide.
2. Ne définissez pas `MASTER_ENCRYPTION_KEY` (ou donnez exactement la clé d'origine).
3. Sur l'écran 1 de l'assistant : **Restaurer une sauvegarde**, choisissez le fichier et saisissez la phrase de passe (jeton d'installation exigé hors connexion locale).
4. Le serveur se reconstruit ; connectez-vous avec les anciens identifiants. Les modules optionnels manquants sont réinstallés par la [réparation du catalogue](catalogue-modules.md).

L'archive est vérifiée en entier avant la première écriture. Une restauration ne remplace jamais une installation qui a des comptes ou des identifiants au coffre.

## Limites

- Pas d'instantané cohérent entre collections : une écriture pendant la sauvegarde peut n'apparaître que d'un côté.
- Pas de restauration par-dessus une installation active, ni de lecture directe depuis la destination : récupérez d'abord le fichier.
- Pas d'outil MCP.

## API

`GET /api/system/backup` · `POST /api/system/backup/run` · `POST /api/system/backup/download` (admin, audités) · `POST /api/system/setup/restore` (assistant seulement). Code : `core/backend/src/backup/`.
