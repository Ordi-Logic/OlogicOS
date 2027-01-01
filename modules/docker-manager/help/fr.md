## À quoi sert ce module
**Docker Manager** supervise et administre des moteurs Docker locaux ou distants : conteneurs, stacks Compose, logs, images, volumes, réseaux et Swarm. Une instance = un hôte Docker.

## Mise en route
1. Ajoutez une instance et choisissez le **Mode de connexion** (SSH recommandé pour un hôte distant).
2. En SSH, **Récupérer l'empreinte** puis **Épingler** la clé d'hôte.
3. **Tester la connexion**, puis enregistrez.

## Fonctionnalités
### Conteneurs & Stacks
- Vue **Par stack** ou **Liste**, recherche et filtre d'état.
- Démarrer, arrêter, redémarrer, mettre en pause, supprimer ; actions groupées sur une stack.
- **Inspecter** : montages, variables (masquées), réseau, labels, JSON.
- **Modifier** recrée le conteneur ; les volumes sont conservés et l'ancien est rétabli en cas d'échec.

### Console / Logs
Recherche, niveau, suivi en direct, copie et téléchargement.

### Images, volumes & réseaux
Liste et suppression (le nom est à retaper pour un volume). **Nettoyer les images orphelines** affiche d'abord une estimation. Sur un gros hôte, le nettoyage peut prendre plusieurs minutes.

**Épuration automatique** (réglage par instance, administrateur, désactivée par défaut) supprime périodiquement les images orphelines, ou toutes les images inutilisées. Elle ne touche jamais aux volumes ni aux réseaux.
- La première exécution a lieu une période après l'enregistrement. Elle est reportée si l'hôte est injoignable ou pendant un déploiement.
- L'âge minimal se compte depuis la construction de l'image, pas depuis sa dernière utilisation.
- Le mode « toutes les inutilisées » supprime aussi les anciennes versions gardées pour revenir en arrière et les images construites localement.
- Si l'hôte de l'instance change, enregistrez à nouveau le réglage.

### + Déployer
Un conteneur ou une stack Compose (valider la syntaxe et les ports avant). La progression est affichée. Les modèles prêts à l'emploi sont dans le **Catalogue d'applications**.

**Depuis un dépôt** (onglet Stack Compose) : si le module GitHub ou Gitea a une instance, choisissez instance, dépôt, branche et chemin du fichier Compose, puis **Charger le fichier**. La stack reste liée au dépôt : **Modifier** puis **Redéployer depuis le dépôt** reprend la dernière version du fichier en conservant les variables (les retouches manuelles sont alors remplacées). Seul le fichier Compose est lu. Accès au module d'origine requis pour créer la liaison. Indisponible sur un hôte géré par un satellite.

### Swarm
Aperçu, nœuds, services, stacks, secrets, configs et réseaux overlay. **Former un swarm…** relie plusieurs instances. Ouvrez les ports 2377/tcp, 7946/tcp+udp et 4789/udp entre les hôtes. La gestion se fait depuis un manager.

### Widget
Conteneurs en cours, arrêtés et en erreur, CPU et RAM.

Consulter l'inventaire est ouvert à tous ; les logs, l'inspection et les actions sont réservés aux administrateurs et opérateurs. L'affichage des valeurs sensibles est réservé à l'administrateur et journalisé.

Modèles de widget : à l'ajout au bureau, la liste **Modèle** propose, en plus de **Standard** : **Top 10 CPU (conteneurs)**, **Top 10 mémoire (conteneurs)**. Le modèle se change ensuite avec le bouton engrenage du widget (**Réglages du widget**). La vue « toutes les instances » n'existe qu'en Standard.

## Configuration
| Champ | Rôle |
| --- | --- |
| Mode de connexion | `ssh` (tunnel chiffré, aucun port Docker exposé), `local-socket` (socket monté : accès équivalent root) ou `tcp-proxy` (préférez TLS). |
| Hôte, port, utilisateur, authentification | Accès SSH ou TCP. |
| Empreinte de la clé d'hôte | Protège contre l'usurpation. |
| TLS, certificats | Pour le proxy TCP. |
| Racines de montage hôte autorisées | Dossiers de l'hôte que les déploiements peuvent monter. |
| Autoriser le socket Docker / le réseau « host » | Désactivé par défaut ; à n'activer qu'en connaissance de cause. |
| Intervalle de collecte (s) | 15 par défaut. |

## Dépannage
- **Hôte injoignable** : vérifiez l'adresse, le port, le compte et que l'utilisateur SSH a accès à Docker.
- **Port déjà publié** : changez le port hôte.
- **Modification refusée pour un conteneur de stack** : modifiez le Compose de la stack.
- **Application demandant le socket Docker** : activez l'option sur l'instance.
- **Dernier manager** : on ne peut ni le rétrograder, ni le retirer, ni le faire quitter.
