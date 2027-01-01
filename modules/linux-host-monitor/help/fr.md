## À quoi sert ce module
**Linux Host Monitor** supervise et entretient des machines Linux distantes par SSH, sans agent : métriques, mises à jour, services systemd, processus et redémarrage.

## Mise en route
1. Sur la machine cible, prévoyez un compte SSH (avec `sudo` pour les actions).
2. Ajoutez une instance : nom, adresse, utilisateur, mot de passe ou clé privée.
3. **Tester la connexion SSH** : le test indique la distribution, le gestionnaire de paquets et le niveau de privilèges.
4. Cliquez **Épingler la clé d'hôte** pour refuser ensuite toute autre machine à la même adresse.

## Fonctionnalités
### Vue d'ensemble & ressources
Processeur, mémoire, swap, systèmes de fichiers, interfaces réseau et historiques. Boutons **Terminal SSH** et **Redémarrer l'hôte** (confirmation en saisissant le nom de l'hôte).

### Mises à jour & paquets
**Vérifier les MAJ**, puis installer les correctifs de sécurité, une sélection ou tout. La sortie s'affiche en direct. Un badge signale les paquets de sécurité et de noyau. Lancée depuis le Co-Pilote, une installation longue est suivie en arrière-plan : il est réveillé à la fin et donne le résultat.

### Services systemd & journaux
Filtre (tous, en échec, actifs), démarrer, arrêter, redémarrer, recharger, et les 50 dernières lignes du journal.

### Processus
Tri par CPU ou mémoire et envoi d'un signal (arrêt propre ou immédiat). `sshd`, `systemd` et `init` sont protégés.

### Widget
Charge de l'hôte, mises à jour en attente et redémarrage requis.

Les actions sont réservées aux administrateurs et aux opérateurs.

Autre modèle de widget, **Parc à mettre à jour** (à choisir dans la liste « Modèle », à l'ajout ou depuis l'engrenage) : les mises à jour en attente des hôtes choisis, les plus urgents en tête : correctifs de sécurité, puis redémarrage requis.

## Configuration
| Champ | Rôle |
| --- | --- |
| Nom de l'instance, Adresse IP / FQDN, Port SSH | Cible (port 22 par défaut). |
| Empreinte de la clé d'hôte | Recommandée contre l'usurpation. |
| Utilisateur, Authentification | Clé privée (par défaut) ou mot de passe. |
| Mot de passe sudo | Seulement si le compte n'a pas `NOPASSWD`. |
| Rafraîchir le cache des paquets | Lance `apt-get update` avant l'audit. |
| Audit des mises à jour (heures) | Fréquence de l'audit (6). |
| Intervalle de collecte (s) | Fréquence des métriques (30). |

## Dépannage
| Message | Que faire |
| --- | --- |
| Authentification refusée | Vérifiez le compte, la clé ou le mot de passe. |
| Clé d'hôte différente | La machine a été réinstallée ou usurpée : vérifiez avant de mettre à jour l'empreinte. |
| sudo exige un mot de passe | Renseignez-le ou configurez `NOPASSWD`. |
| Une installation est déjà en cours | Attendez la fin de l'opération. |
| Mise à jour partielle non supportée | Sur Arch, utilisez **Tout mettre à jour**. |
| systemd indisponible | L'onglet Services ne s'applique pas à cet hôte. |

### Extinction (MCP)
L'outil `linux_host_monitor_poweroff_host` éteint l'hôte (validation humaine, nom de l'hôte à confirmer). Utilisé aussi par les plans d'arrêt du module Onduleur.
