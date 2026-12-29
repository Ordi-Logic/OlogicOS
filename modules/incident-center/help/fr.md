## À quoi sert ce module
Le **Centre d'incidents** est la console de supervision : il regroupe les alertes de tous les modules, les déduplique, les corrèle (parent/enfant), gère les maintenances et l'escalade.

## Mise en route
1. Ajoutez l'instance (une seule) depuis « Modules & instances ».
2. Réglez les alertes dans l'onglet **Règles d'alertes** de chaque instance surveillée.
3. Pour être prévenu, créez une **politique d'escalade** vers une intégration (notification ou courriel).

## Fonctionnalités
### Incidents actifs
- En-tête : temps moyen de résolution, incidents ouverts et corrélés.
- Filtres par sévérité, module et statut.
- Actions : **Acquitter** (stoppe l'escalade), **Marquer résolu**, **Sourdine** 1, 4 ou 24 h, notes d'intervention.
- Sur mobile, touchez un incident actif de l'accueil pour ouvrir son détail ; « Tous les incidents » revient à la liste.
- Détail : chronologie, métriques et seuils, erreur technique, impact topologique.
- Analyse Co-Pilote IA : cause probable et vérifications suggérées. Aucune action n'est exécutée automatiquement.
- Les anomalies **en observation** ne sont pas encore confirmées : ni incident ni notification.

### Fenêtres de maintenance
Ponctuelles ou récurrentes, sur tout, un module ou une instance. Les alertes concernées sont mises en sourdine.

### Redémarrage et mises à jour
Pendant les 5 minutes qui suivent un démarrage, et pendant la mise à jour du maître ou d'un satellite (puis 5 minutes), les nouveaux incidents sont créés **en sourdine** et les notifications d'avertissement ne partent pas. Un incident rétabli entre-temps se ferme sans bruit ; s'il persiste, il est rouvert puis escaladé. Le délai après démarrage se règle avec `OLOGICOS_STARTUP_GRACE_SEC` (0 = désactivé).

### Politiques d'escalade
Sévérité minimale, modules visés, paliers différés (après N minutes), canal, destinataires, langue et notification du rétablissement.

### Historique & statistiques
Volume, résolutions, modules les plus bruyants, alertes répétitives.

### Widget
Compteurs par sévérité et accès direct à l'incident.

## Configuration
| Champ | Rôle |
| --- | --- |
| Fenêtre de corrélation parent/enfant (s) | Délai pour rattacher une alerte à sa cause amont (60). |
| Expiration des alertes sans rétablissement (min) | Clôt les alertes qui ne sont plus revues (60). |
| Triage IA des incidents | Active le pré-diagnostic par le Co-Pilote. |
| Rétention des incidents résolus (jours) | Durée de conservation (90). |

## Dépannage
- **Aucune notification** : il faut au moins une politique active, dont la sévérité minimale couvre l'alerte, et une intégration fonctionnelle.
- **Incident en retard** : la règle d'alerte exige plusieurs détections consécutives.
- **Co-Pilote indisponible** : configurez le module Co-Pilote ou désactivez le triage IA.
