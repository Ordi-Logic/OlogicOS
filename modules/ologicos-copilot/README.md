# ologicos-copilot — Assistant IA & console MCP

Une instance = un profil LLM (Ollama, OpenAI-compatible, Anthropic). L'assistant découvre les outils MCP des modules chargés (`ctx.mcp`), les appelle en boucle (tool calling, streaming) et demande l'approbation humaine avant toute action modificatrice.

## Pipeline en 2 étapes
Un routeur d'intention (modèle léger, configurable séparément ; « même modèle » par défaut ; réglages globaux dans l'onglet **Routeur** de l'éditeur de workflow) choisit un **spécialiste** (6 par défaut : général, réseau, infra, bases de données, exploitation, domotique/médias ; modifiables, réinitialisables, et extensibles par des spécialistes personnalisés dans l'onglet **Spécialistes**) et 5 à 8 outils ; seuls ces schémas sont envoyés au modèle principal. Les **recettes** (playbooks multi-étapes : outils chargés d'office + étapes injectées dans le prompt) viennent du cœur du module, des manifestes (`copilot.recipes`) et de l'onglet **Recettes** de l'éditeur, où l'administrateur crée ses propres recettes (`custom.<id>`, lecture seule + « Dupliquer » pour les autres). Repli automatique sur le spécialiste général si le routage échoue. Le cheminement est visible en direct (bouton « Afficher le cheminement »). Désactivable par instance (`routingEnabled`). Détails : `CLAUDE.md`.

## Outils de conversation
- **Autoriser pour la session** : sur la carte d'approbation, un outil peut être autorisé pour le reste de la conversation (cette instance ou toutes), 8 h, révocable. Perdu au redémarrage.
- **Questions** : l'assistant peut afficher un formulaire (texte, nombre, oui/non, choix) et attend la réponse.
- **Vérifications différées** : « revérifie dans 5 minutes » ou « préviens-moi quand la VM est revenue » programment un réveil réel, même fenêtre fermée. Pendant un réveil, les outils autorisés pour la session s'exécutent sans personne devant l'écran.
- **Pré-approbation** : si la tâche programmée prévoit une action modificatrice, le Co-Pilote la présente tout de suite : « Pré-approuver » (elle s'exécutera sans vous attendre) ou « Me demander au moment » (la carte vous attend 24 h).
- **Liste d'étapes** affichée pour les opérations longues, **mémoire du homelab** par utilisateur (bouton dans l'en-tête), **notification externe** via les connecteurs de Paramètres système.

## Prérequis / réglages
- Modèle supportant le **tool calling** (le bouton « Tester la connexion LLM » le vérifie réellement).
- `MCP_TOOL_TIMEOUT_MS` : l'outil MCP `ologicos_copilot_ask_diagnostic` exécute une boucle LLM complète ; prévoir 120000 ou plus.
- `OLOGICOS_COPILOT_APPROVAL_TTL_MS` (défaut 600000) : durée avant refus automatique d'une approbation.
- `OLOGICOS_COPILOT_QUESTION_TTL_MS` (défaut 600000) : durée d'attente d'une réponse à un formulaire.
- `OLOGICOS_COPILOT_FOLLOWUP_APPROVAL_TTL_MS` (défaut 86400000) : durée d'attente d'une approbation demandée pendant un réveil.
- `OLOGICOS_COPILOT_FOLLOWUP_TICK_MS` (défaut 15000) : fréquence de balayage des réveils programmés.

## Sécurité
- Outil non `readOnly` ⇒ approbation humaine (`destructive` : toujours ; sinon selon `requireApprovalForDangerousTools`).
- Rôle autre qu'admin/operator ⇒ lecture seule. Événements de flux privés à l'utilisateur demandeur.
- Secrets masqués avant le LLM, l'interface et la base ; résultats d'outils traités comme données non fiables.
- Les approbations en attente ne survivent pas à un redémarrage (expirées, conversation « interrompue »).

## Tests
`cd core/backend && node --test src/ologicos-copilot.test.js` · `cd core/frontend && npx vitest run ../../modules/ologicos-copilot`
