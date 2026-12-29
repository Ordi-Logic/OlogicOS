## À quoi sert ce module
**OlogicOS Co-Pilot** est l'assistant IA : vous interrogez et pilotez votre infrastructure en langage naturel. Il agit par les outils des modules, avec vos droits seulement.

## Mise en route
1. Ajoutez une instance (un profil LLM) : fournisseur, URL de base, modèle et, au besoin, clé d'API.
2. **Tester la connexion LLM** : serveur joignable, modèle disponible et appel d'outils pris en charge.
3. Posez votre première question.

## Fonctionnalités
### Discussion
Entrée envoie, Maj+Entrée ajoute une ligne. Dictée, arrêt de la réponse et signalement d'une mauvaise réponse. En rôle lecteur, seul le diagnostic est possible.

### Approbations
Toute action qui modifie quelque chose affiche une carte **Approbation requise** (action, instance). Les instances y sont désignées par leur nom, y compris dans le détail des arguments. Vous pouvez autoriser un outil pour la conversation pendant 8 h, puis **Révoquer**. Les mots de passe saisis sur la carte ne sont jamais envoyés au modèle. Quand l'information déjà connue montre qu'il n'y a rien à faire (par exemple aucune mise à jour en attente), aucune approbation n'est demandée et l'action n'est pas comptée comme une erreur.

Sans réponse après 15 secondes, une notification est envoyée à vos appareils (notifications push activées, ou application Android 0.6.0 reliée dans **Téléphones**). Elle indique l'action et l'instance, avec **Approuver** et **Refuser**. Une action destructive ou demandant un mot de passe n'offre que **Refuser** : touchez la notification pour ouvrir la carte complète. L'objet précis visé (telle machine virtuelle) n'apparaît que sur la carte : en cas de doute, ouvrez-la avant d'approuver. L'application Android demande le déverrouillage pour approuver ; la notification du navigateur ne le garantit pas. iOS et Firefox n'affichent pas les boutons.

### Questions
Le Co-Pilote peut suspendre sa réponse pour vous poser un formulaire. Pour choisir une machine, un service ou un stockage, il affiche la liste par nom, filtrée selon le besoin et limitée à ce que vous pouvez voir. Seuls les stockages ouverts à l'IA par un administrateur sont proposés.

### Historique, mémoire et réveils
- Sessions conservées dans le panneau latéral.
- **Mémoire du homelab** : notes retenues à votre demande (« Retiens que… »), propres à vous.
- Vérifications programmées : le Co-Pilote revient plus tard ; les actions prévues peuvent être pré-approuvées.

### Prompts et inspecteur
**Mes prompts** personnalise les raccourcis. L'**Inspecteur MCP** liste les outils actifs, permet de les désactiver ou de les tester. **Afficher le cheminement** montre le spécialiste, les outils retenus et les jetons. Chaque appel d'outil de la conversation affiche la taille estimée de sa réponse en tokens (≈).

### Éditeur de workflows (administrateur)
Onglets Workflow, Routeur, Spécialistes, Recettes et Évaluation. Le workflow intégré est en lecture seule : dupliquez-le pour créer le vôtre. Un workflow ne peut jamais élargir les droits ni contourner les approbations.

### Widget
Champ de question et suggestions.

## Configuration
| Champ | Rôle |
| --- | --- |
| Type de fournisseur | `ollama`, `openai-compatible` ou `anthropic`. |
| URL de base, clé d'API, modèle | Accès au modèle. En HTTP la clé transite en clair. |
| Température | 0,2 par défaut ; plus bas = plus stable. |
| Fenêtre de contexte | 32768 par défaut avec Ollama. Trop petite, des outils sont écartés et les anciens résultats sont résumés pendant une longue demande. |
| Modèle de secours | Utilisé après un nouvel essai sans succès. |
| Itérations d'outils max | Nombre de tours d'outils par réponse (8). |
| Exiger une approbation humaine | Recommandé : laisser activé. |
| Directives personnalisées | Texte ajouté au prompt système. |
| Ignorer les erreurs de certificat | Uniquement pour un serveur auto-signé de confiance. |
| Afficher le cheminement, Workflow | Préférences par défaut de l'instance. |

## Dépannage
- **Échec du test** : vérifiez l'URL (joignable depuis le serveur OlogicOS, pas seulement depuis votre poste) et la clé.
- **Le modèle n'utilise pas les outils** : choisissez un modèle avec appel d'outils.
- **Limite d'itérations atteinte** : augmentez la limite ou découpez la demande.
- **Réponse coupée** : la limite de longueur du modèle est atteinte.
