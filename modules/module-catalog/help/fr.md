## À quoi sert ce module
Le **Catalogue de modules** installe, met à jour et retire les modules d'OlogicOS par lot, avec retour arrière automatique. Les changements sont réservés aux administrateurs.

## Mise en route
Ouvrez le catalogue et cliquez **Actualiser** pour lire les versions disponibles.

## Fonctionnalités
### Parcourir
- Filtrez par édition (Système, Homelab, Pro, Enterprise) et par état (installés, non installés, mises à jour), ou recherchez par nom.
- Chaque fiche indique la version, le nombre d'instances, les modules avec lesquels il interagit et la version d'OlogicOS exigée.

### Préparer un lot
1. Choisissez **Installer**, **Mettre à jour**, **Retirer** ou **Tout mettre à jour**.
2. Cliquez **Vérifier le lot** : le récapitulatif liste aussi les dépendances npm.
3. **Appliquer et redémarrer**.

OlogicOS télécharge et compile sans interruption (quelques minutes), puis redémarre. En cas d'échec, l'état précédent est restauré. L'**Historique** garde la trace des lots. Si le système a refusé une opération (`EPERM`, `EACCES`…), le journal du lot indique l'opération et le chemin concernés.

### Widget
Nombre de modules installés et de mises à jour disponibles.

## Configuration
Aucun champ à remplir. Retirer un module conserve ses données, mais exige d'avoir d'abord supprimé ses instances. Les modules requis par le système ne peuvent pas être retirés.

## Dépannage
| Message | Que faire |
| --- | --- |
| Exige OlogicOS (version) | Mettez d'abord OlogicOS à jour. |
| Ce module a encore des instances | Supprimez-les dans « Modules & instances ». |
| Le catalogue a changé | Relancez la vérification du lot. |
| Quota GitHub atteint | Réessayez plus tard. |
| La compilation a échoué | Rien n'a été changé ; consultez les journaux du serveur. |
| Modifications git locales | Validez-les et poussez-les avant de recommencer. |
