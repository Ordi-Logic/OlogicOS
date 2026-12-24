## À quoi sert ce module
Le **Catalogue d'applications** installe des applications sur vos machines déjà déclarées : hôtes Docker, Linux (SSH), Windows, ou un nouveau conteneur LXC sur Proxmox. Quand l'application correspond à un module, son instance peut être ajoutée à OlogicOS à la fin.

## Mise en route
1. Déclarez au moins une machine : instance Docker, hôte Linux, Windows ou Proxmox.
2. Ouvrez le catalogue, choisissez une application et cliquez **Déployer**.
3. Choisissez la machine, vérifiez les paramètres, confirmez.

## Fonctionnalités
### Catalogue
- Chaque fiche indique les plateformes possibles : Docker, Linux, LXC (Proxmox), Windows.
- Filtrez par plateforme, catégorie ou origine (module, intégrée, personnalisée).
- **Déployer** demande un compte administrateur ou opérateur.

### Ajouter l'instance à OlogicOS
- Case cochée : l'instance du module est créée, et OlogicOS surveille et administre l'application.
- Case décochée, ou module non installé : l'application est installée, mais OlogicOS ne la gère pas. Les mots de passe générés sont rangés dans votre **coffre-fort**.

### Déploiements
L'onglet **Déploiements** garde l'historique : état, journal, adresse d'accès. Après un échec, **Nettoyer** supprime ce qui a été créé (conteneurs, volumes, LXC). Une installation Linux native ou Windows ne se nettoie pas automatiquement.

### Mes recettes
Réservé aux administrateurs, car une recette s'exécute en administrateur sur la machine.
1. **Nouvelle recette** : partez d'une recette vide ou d'une copie. **Dupliquer** existe aussi sur chaque fiche.
2. **Général** : nom, icône, module lié. **Paramètres** : ce que l'on demande au déploiement et les mots de passe générés.
3. **Plateformes** : image Docker, fichier Compose, paquets Linux ou installateur Windows. Le bouton **{ }** insère un paramètre ou un mot de passe.
4. **Instance** : ce que contiendra l'instance du module lié.
5. **Vérification** : erreurs à corriger et aperçu de ce qui sera exécuté.

**Publier** rend la recette disponible aux opérateurs ; un brouillon reste invisible pour eux. **Exporter** et **Importer** échangent une recette en fichier ; un import arrive toujours en brouillon.

### Widget
Derniers déploiements et leur état.

## Configuration
Aucun champ à remplir.

## Dépannage
| Message | Que faire |
| --- | --- |
| Aucune machine compatible n'est déclarée | Ajoutez une instance Docker, Linux, Proxmox ou Windows. |
| L'instance Docker n'autorise pas l'accès demandé | Autorisez le socket Docker dans les réglages de cette instance. |
| Le port est déjà utilisé | Choisissez un autre port. |
| Le service n'a pas répondu à temps | Consultez le journal ; l'application démarre peut-être encore. |
| Le compte Windows doit être administrateur | Utilisez un compte administrateur dans l'instance Windows. |
| L'empreinte de l'installateur ne correspond pas | Le fichier a changé chez l'éditeur : mettez la recette à jour. |
| Cette recette a été modifiée entre-temps | Fermez-la et rouvrez-la. |
