# OlogicOS Pocket View — PWA & vue mobile

## Installation (PWA)
- **Android / Chrome, Edge desktop** : menu du navigateur → « Installer l'application » (ou bouton **Installer** de l'onglet *Système*).
- **iPhone / iPad (Safari)** : Partager → « Sur l'écran d'accueil ». Le démarrage est en plein écran (`display: standalone`).
- Le service worker (`/sw.js`, production uniquement) ne met en cache **que** l'app shell statique (HTML, assets hachés, icônes). Il ne touche **jamais** `/api`, `/mcp`, `/socket.io` ni aucune requête non-GET : les données sont toujours temps réel. Hors ligne, un bandeau « Hors ligne — Reconnexion à OlogicOS... » s'affiche.
- Une nouvelle version n'est activée qu'à la demande (bouton de l'onglet *Système*), pour ne jamais interrompre une mise à jour système.
- Icônes : `public/icons/*.svg` → PNG versionnés via `node scripts/gen-icons.mjs`.

## Bascule Desktop / Pocket
`useViewportMode()` (`src/hooks`) : `< 768 px` → Pocket ; 768–1023 px (tablette) et ≥ 1024 px → bureau inchangé. Le mode se force (Auto · Mobile / Pocket · Bureau Desktop) depuis le menu profil ou l'onglet *Système* (préférence de l'appareil, `localStorage ologicos.viewport`).

## Onglets Pocket
1. **Pocket** — incidents ouverts avec **Ack** (bouton ou glissement vers la droite), actions rapides, widgets du bureau actif sur une colonne.
2. **Modules** — lanceur par famille, Workspace en plein écran (le bouton Retour du téléphone le ferme).
3. **Co-Pilote IA** — Workspace du module déclarant `ui.pocket.chat` (puces de commandes, dictée vocale si le navigateur la supporte, cartes d'approbation larges).
4. **Système** — profil, mises à jour, connecteurs, scheduler, paramètres généraux, mode d'affichage, installation, déconnexion.

## Contribuer à Pocket depuis un module : `ui.pocket`
Le cœur ne connaît aucun module : tout passe par le manifeste.
```json
"ui": { "pocket": {
  "chat": true,
  "incidents": { "list": "/incidents?status=open", "ack": "/incidents/:id/ack" },
  "quickActions": [ { "id": "reboot", "tool": "mon_module_reboot", "label": "pocket.reboot", "icon": "play", "args": { }, "confirm": true } ]
} }
```
- `incidents.list` : `GET` relatif à `/api/modules/<id>` renvoyant `[{ id, title, severity: info|warning|error|critical, status, contextLine? }]` ; `incidents.ack` : `POST` avec le jeton `:id` (réservé admin/operator côté module).
- `quickActions[].tool` doit être un outil MCP **déclaré** du module (sinon le manifeste est refusé). Le navigateur n'envoie que `moduleId` + `actionId` à `POST /api/pocket/actions` : outil et arguments sont lus dans le manifeste, rôle admin/operator, confirmation (`confirmed: true`) exigée pour un outil `destructive: true` ou une action `confirm`, exécution via le runtime MCP (audit des outils non lecture seule). Sans `instanceId`, la première instance activée est utilisée. Les arguments fixes ne doivent contenir aucun secret.
- Dans un Workspace, `useIsPocket()` (`@ologicos/sdk`) indique la vue mobile (tiroirs, cibles tactiles).
