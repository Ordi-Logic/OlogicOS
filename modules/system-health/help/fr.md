## À quoi sert ce module
**Santé système** surveille le processeur, la mémoire et le disque de la machine qui héberge OlogicOS (ou d'un nœud satellite où s'exécute l'instance).

## Mise en route
Ajoutez une instance depuis « Modules & instances ». Créez-en une par point de montage à surveiller.

## Fonctionnalités
- **Processeur** : utilisation et charge sur 1, 5 et 15 minutes.
- **Mémoire** et **Disque** : occupation du point de montage choisi.
- **Système** : hôte et durée de fonctionnement.
- **Instances sur ce nœud** : les instances qui tournent sur la même machine.
- **Seuils** : un dépassement est signalé à l'écran et par une alerte.

### Widget
Les mesures principales, directement sur le bureau.

## Configuration
| Champ | Rôle |
| --- | --- |
| Point de montage à surveiller | Chemin du disque mesuré, `/` par défaut. |
| Alerte CPU / mémoire / disque (%) | Seuils déclenchant une alerte (85, 90 et 90 par défaut). |

## Dépannage
- **En attente de la première mesure** : patientez le temps d'un cycle de collecte.
- **Chemin illisible** : le point de montage n'existe pas ou n'est pas accessible au serveur (vérifiez les volumes du conteneur).
