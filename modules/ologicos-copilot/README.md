# ologicos-copilot — Assistant IA & console MCP

Une instance = un profil LLM (Ollama, OpenAI-compatible, Anthropic). L'assistant découvre les outils MCP des modules chargés (`ctx.mcp`), les appelle en boucle (tool calling, streaming) et demande l'approbation humaine avant toute action modificatrice.

## Prérequis / réglages
- Modèle supportant le **tool calling** (le bouton « Tester la connexion LLM » le vérifie réellement).
- `MCP_TOOL_TIMEOUT_MS` : l'outil MCP `ologicos_copilot_ask_diagnostic` exécute une boucle LLM complète ; prévoir 120000 ou plus.
- `OLOGICOS_COPILOT_APPROVAL_TTL_MS` (défaut 600000) : durée avant refus automatique d'une approbation.

## Sécurité
- Outil non `readOnly` ⇒ approbation humaine (`destructive` : toujours ; sinon selon `requireApprovalForDangerousTools`).
- Rôle autre qu'admin/operator ⇒ lecture seule. Événements de flux privés à l'utilisateur demandeur.
- Secrets masqués avant le LLM, l'interface et la base ; résultats d'outils traités comme données non fiables.
- Les approbations en attente ne survivent pas à un redémarrage (expirées, conversation « interrompue »).

## Tests
`cd core/backend && node --test src/ologicos-copilot.test.js` · `cd core/frontend && npx vitest run ../../modules/ologicos-copilot`
