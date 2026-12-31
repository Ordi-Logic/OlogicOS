# Node.js / PM2 (édition Pro)

Déploie et administre des applications Node.js exécutées par PM2, sur un hôte Linux ou dans un conteneur Docker.

## Machine cible
Une instance désigne une machine **déjà déclarée** dans OlogicOS ; aucun identifiant n'est ressaisi ni copié. Seules les machines visibles par l'utilisateur sont proposées, et le serveur le revérifie à l'enregistrement.

| Machine choisie | Modes | Ce qui est préparé automatiquement |
| :--- | :--- | :--- |
| Linux (SSH) | Natif | Node.js (dépôt NodeSource), PM2, unzip, démarrage systemd. root ou `sudo` sans mot de passe ; apt ou dnf. |
| Linux (SSH) | Docker | Image `ologicos-pm2:<version>` et conteneur dédié ; utilisateur membre du groupe `docker`. |
| Hôte Docker (Docker Manager : socket local, SSH ou TCP/TLS) | Docker | Image officielle `node`, conteneur dédié, puis PM2 installé dans le conteneur (accès Internet requis). |

La préparation démarre seule dès que l'instance a une machine (au plus tard au relevé suivant, ou à l'ouverture de l'instance), avec la sortie en direct. Une machine déjà prête n'est pas modifiée. Un échec n'est pas relancé seul : bouton « Réessayer ». Changer de machine ou de réglages de conteneur relance la préparation (le conteneur est recréé, les projets sont conservés). Sur une machine Linux, elle installe des paquets avec les droits root (compte root ou `sudo` sans mot de passe). L'onglet « Hôte » permet de vérifier et de réinstaller.

Les projets vivent dans le volume `<conteneur>-apps`, conservé quand le conteneur est recréé.

## Plusieurs projets
Une instance héberge autant de projets que voulu (« + Nouveau projet »), chacun avec ses versions, son `.env`, ses réglages PM2 et son port. Au premier déploiement, le port est le `PORT` du `.env` s'il existe, sinon le premier libre à partir de 3000 ; il est transmis au projet dans la variable `PORT`. Deux projets ne peuvent pas avoir le même port.

En mode Docker « bridge », le port doit être publié par le conteneur (défaut : 3000 à 3019). Après un changement de ports, recréez le conteneur.

## Exposition Traefik
Par projet, dans l'onglet « PM2 » : sous-domaine, domaine, HTTPS. Rien n'est exposé sans activation. La demande est appliquée par le module Traefik (resynchronisation sous une minute). Avec un socket Docker local, l'adresse de la machine est inconnue : saisissez-la. Traefik doit pouvoir joindre la machine sur le port du projet.

## Créer un projet sans archive
Onglet « Déploiement », nouvelle application, « À partir d'un modèle » : serveur HTTP (sans dépendance), Express, ou projet vide. Le projet est installé, lancé et observé comme un déploiement. Un nom déjà pris est refusé ; un échec avant le lancement ne laisse rien sur la machine ; un projet installé qui ne démarre pas est conservé.

## Fichiers du projet (gestionnaire de fichiers)
Onglet « État », « Fichiers » : « Monter comme stockage » ajoute la version en service au gestionnaire de fichiers, en lecture et écriture, sans copier d'identifiants. L'accès est réservé à l'administrateur tant qu'il n'est pas ouvert (gestionnaire de fichiers, « Accès »).

- Redémarrez le projet après une modification. Après un changement de `package.json`, utilisez « Réinstaller les dépendances ».
- Les modifications portent sur la version en service : un nouveau déploiement ZIP les remplace, un retour arrière revient aux fichiers de l'ancienne version.
- `.env*` et `node_modules` sont cachés. Les liens symboliques (dont les dossiers persistants) ne sont pas suivis.
- Indisponible pour une machine gérée par un satellite.

## Déployer
Onglet « Déploiement » : nom de l'application et archive `.zip` (100 Mo maximum), avec `package.json` à la racine ou dans un dossier unique, sans `node_modules`.

Étapes : contrôle de l'archive, envoi, extraction, liens vers les données partagées, `npm ci` (ou `npm install`), script de construction facultatif, bascule, démarrage PM2, observation. Si l'application s'arrête ou redémarre pendant l'observation, la version précédente est rétablie. Une application neuve (sans version précédente) qui ne démarre pas est au contraire conservée, pour être configurée puis redémarrée ; l'opération réussit avec l'avertissement « non démarrée » (`started: false`). Cinq versions sont conservées ; une version hors service peut aussi être supprimée à la main (onglet « Déploiement »).

Les **dossiers persistants** (ex. `uploads`) et le `.env` survivent aux versions. Le `.env` de la première archive amorce le fichier partagé ; ensuite celui de l'hôte fait foi.

## Depuis GitHub
Onglet « Déploiement », « Depuis GitHub » : adresse du dépôt, branche, tag ou commit facultatif (défaut : branche par défaut). Le serveur OlogicOS télécharge l'archive du commit puis suit les étapes d'un déploiement ZIP ; la machine n'a besoin ni de `git` ni d'accès à GitHub.

Avant toute écriture sur la machine, le projet doit avoir à la racine un `package.json` valide, avec `scripts.start`, un fichier d'entrée (`main` ou `index.js`), ou un script `build` qui produit `main`. Au premier chargement, `build` devient le script de construction.

La source est mémorisée par projet et « Mettre à jour » redéploie la dernière version. Pour un dépôt privé, utilisez un jeton *fine-grained* limité au dépôt (« Contents : Read-only ») : chiffré (AES-256-GCM), jamais renvoyé ni envoyé à la machine, jamais réutilisé pour un autre dépôt. Un envoi ZIP sur le projet, ou sa suppression, oublie la source.

L'IA peut charger un dépôt public et mettre à jour une source mémorisée ; elle ne reçoit jamais de jeton.

Non pris en charge : sous-dossier d'un monorepo, liens symboliques, sous-modules, Git LFS, GitHub Enterprise.

## `.env`
Édition clé/valeur ou texte, commentaires préservés. Les valeurs sont masquées ; les révéler est audité (fichier complet : administrateur). Un `viewer` ne voit que les noms. Redémarrez l'application après modification. Elle doit charger son `.env` elle-même, ou activez « Charger le `.env` au lancement » (fichier Node.js uniquement, Node ≥ 20.6).

## PM2
Fichier Node.js (`fork` ou `cluster`) ou script npm (`fork` seulement), instances, limite mémoire, redémarrage cron, arguments, variables non secrètes. L'onglet « État » montre aussi les processus PM2 lancés hors du module (démarrer, arrêter, redémarrer, recharger).

## Limites
- Hôte Docker : une commande qui dépasse son délai n'est pas tuée dans le conteneur (les installations, constructions et scripts sont bornés par `timeout`).
- Non délégable aux satellites.
- Les journaux affichés masquent les valeurs du `.env` de six caractères ou plus ; une valeur transformée par l'application n'est pas reconnue.
- Les scripts de `package.json` et d'installation exécutent le code du projet avec les droits de l'utilisateur de la machine (ou du conteneur) : ne déployez que des archives de confiance.
- Supprimer l'instance dans OlogicOS ne supprime rien sur l'hôte.
