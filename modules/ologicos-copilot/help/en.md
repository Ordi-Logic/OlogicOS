## What this module is for
**OlogicOS Co-Pilot** is the AI assistant: you query and drive your infrastructure in natural language. It acts through the modules' tools, with your own rights only.

## Getting started
1. Add an instance (an LLM profile): provider, base URL, model and, if needed, API key.
2. **Test LLM connection**: server reachable, model available and tool calling supported.
3. Ask your first question.

## Features
### Conversation
Enter sends, Shift+Enter adds a line. Dictation, stopping a response and reporting a bad answer. With the viewer role, only diagnosis is possible.

### Approvals
Any modifying action shows an **Approval required** card (action, instance). Instances are shown by name, including in the argument details. You may allow a tool for the conversation for 8 h, then **Revoke** it. Passwords typed on the card are never sent to the model. When already known information shows there is nothing to do (for instance no pending update), no approval is requested and the action is not counted as an error.

With no answer after 15 seconds, a notification is sent to your devices (push notifications enabled, or the Android app 0.6.0 paired in **Phones**). It shows the action and the instance, with **Approve** and **Reject**. A destructive action, or one that needs a password, only offers **Reject**: tap the notification to open the full card. The exact object targeted (a given virtual machine) only appears on the card: if in doubt, open it before approving. The Android app asks you to unlock before approving; the browser notification cannot guarantee it. iOS and Firefox do not show the buttons.

### Questions
The Co-Pilot can pause its answer to show you a form. To pick a machine, a service or a storage, it lists them by name, filtered to what is needed and limited to what you can see. Only storages an administrator opened to AI are offered.

### History, memory and wake-ups
- Sessions are kept in the side panel.
- **Homelab memory**: notes kept at your request (“Remember that…”), private to you.
- Scheduled checks: the Co-Pilot comes back later; planned actions can be pre-approved.

### Prompts and inspector
**My prompts** customizes shortcuts. The **MCP Inspector** lists active tools and lets you disable or test them. **Show pipeline path** displays the specialist, selected tools and tokens. Each tool call in the conversation shows the estimated size of its response in tokens (≈).

### Workflow editor (administrator)
Workflow, Router, Specialists, Recipes and Evaluation tabs. The built-in workflow is read-only: duplicate it to create your own. A workflow can never widen rights or bypass approvals.

### Widget
Question field and suggestions.

## Configuration
| Field | Purpose |
| --- | --- |
| Provider type | `ollama`, `openai-compatible` or `anthropic`. |
| Base URL, API key, model | Access to the model. Over HTTP the key travels in clear text. |
| Temperature | 0.2 by default; lower = more stable. |
| Context window | 32768 by default with Ollama. Too small and tools get dropped, and older results are summarised during a long request. |
| Fallback model | Used after a retry without success. |
| Max tool iterations | Tool rounds per answer (8). |
| Require human approval | Recommended: keep enabled. |
| Custom directives | Text added to the system prompt. |
| Ignore certificate errors | Only for a trusted self-signed server. |
| Show pipeline, Workflow | Instance default preferences. |

## Troubleshooting
- **Test failed**: check the URL (reachable from the OlogicOS server, not only from your computer) and the key.
- **The model does not use tools**: choose a model with tool calling.
- **Iteration limit reached**: raise the limit or split the request.
- **Answer truncated**: the model's length limit was reached.
