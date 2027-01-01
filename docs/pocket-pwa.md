# OlogicOS Pocket View — PWA & vue mobile

## Installation (PWA)
- **Android / Chrome, Edge desktop** : menu du navigateur → « Installer l'application » (ou bouton **Installer** de l'onglet *Système*).
- **iPhone / iPad (Safari)** : Partager → « Sur l'écran d'accueil ». Le démarrage est en plein écran (`display: standalone`).
- Le service worker (`/sw.js`, production uniquement) ne met en cache **que** l'app shell statique (HTML, assets hachés, icônes). Il ne touche **jamais** `/api`, `/mcp`, `/socket.io` ni aucune requête non-GET : les données sont toujours temps réel. Hors ligne, un bandeau « Hors ligne — Reconnexion à OlogicOS... » s'affiche.
- Une nouvelle version n'est activée qu'à la demande (bouton de l'onglet *Système*), pour ne jamais interrompre une mise à jour système.
- Icônes : `core/frontend/brand/logo-master.png` → PNG versionnés (web, PWA, Android) via `node scripts/gen-icons.mjs`. L’icône de notification Android (`drawable/ic_status.xml`) est un dessin vectoriel tenu à part.

## Bascule Desktop / Pocket
`useViewportMode()` (`src/hooks`) : `< 768 px` → Pocket, de même qu'un téléphone tactile tenu en paysage (petit côté d'écran < 500 px) ; les tablettes et écrans plus grands → bureau inchangé. Le mode se force (Auto · Mobile / Pocket · Bureau Desktop) depuis le menu profil ou l'onglet *Système* (préférence de l'appareil, `localStorage ologicos.viewport`).

## Onglets Pocket
1. **Pocket** — incidents ouverts avec **Ack** (bouton ou glissement vers la droite) et détail au toucher, actions rapides, widgets sur une colonne.
   - Le bureau affiché se choisit en haut de la section ; chaque appareil retient le sien, sans changer celui de l'ordinateur (pour une vue propre au téléphone, créer un bureau « Mobile » avec **+**). **Gérer le bureau** : renommer, icône, nuance, visibilité, ordre, suppression, duplication d'un bureau partagé.
   - **Organiser** : ajouter, retirer, monter, descendre et régler la hauteur. Ordre et hauteur mobiles (`mobileOrder`, `mobileHeight`) ne modifient pas la disposition sur ordinateur ; l'ajout et le retrait valent pour le bureau sur tous les appareils.
2. **Modules** — lanceur par famille, Workspace en plein écran.
3. **Co-Pilote IA** — Workspace du module déclarant `ui.pocket.chat` (puces de commandes, dictée vocale si le navigateur la supporte, cartes d'approbation larges).
4. **Système** — profil, sections des paramètres système (admin), applications du cœur (instances, événements, coffre, utilisateurs, clés MCP, à propos), mode d'affichage, installation, déconnexion.

La cloche de l'en-tête reprend les notifications de la session et donne accès au journal d'événements.

## Fenêtres en vue mobile
Toute ouverture (`useWindows`, `useOpenWorkspace`, `useOpenInstanceCreator`… depuis un widget, un module ou le shell) s'affiche en plein écran par-dessus l'onglet courant. Changer d'onglet masque la fenêtre sans la démonter (la saisie est conservée) ; « Retour » (bouton ou geste du téléphone) la ferme, avec la confirmation de `useWorkspaceCloseGuard` s'il reste du travail non enregistré. Un module n'a rien à faire de particulier.

## Notifications push
Activation **appareil par appareil** : *Système* → *Mon profil* → *Notifications* → « Notifications sur cet appareil », puis « Envoyer un test ».

Prérequis :
- **HTTPS avec un certificat reconnu par le téléphone** (reverse proxy ; `COOKIE_SECURE=true`, `TRUST_PROXY`). En HTTP ou avec un certificat auto-signé, l'écran explique pourquoi l'activation est impossible.
- **iOS / iPadOS 16.4+** : l'application doit d'abord être ajoutée à l'écran d'accueil.
- Le **serveur** doit pouvoir joindre en sortie les services push (Google FCM, Apple, Mozilla, Microsoft).

Contenu et destinataires : mêmes règles que les courriels personnels (événements `warning` et plus, seuil « Sévérité minimale », modules autorisés, instances privées, une alerte par type et instance toutes les 5 min). La charge ne contient que la gravité, le type et le module. Comme les courriels, le push suit les événements bruts : ni fenêtres de maintenance ni corrélation du Centre d'incidents.

**Approbations du Co-Pilote** : sans réponse après 15 s, le propriétaire de la conversation reçoit une notification (action et instance) avec **Approuver** / **Refuser** ; une action destructive ou à secret n'offre que **Refuser**. Les boutons appellent `POST /api/modules/ologicos-copilot/actions/<id>` avec un jeton à usage unique porté par la notification (chiffrée de bout en bout par Web Push), sans session : qui tient le téléphone peut décider cette demande tant qu'elle est en attente, et le navigateur ne garantit pas le déverrouillage. iOS et Firefox n'affichent pas les boutons : toucher la notification ouvre la demande. L'application Android exige le déverrouillage pour approuver.

Révocation : la déconnexion retire l'abonnement de l'appareil (réactivé à la reconnexion du même compte) ; « déconnecter toutes les sessions », un changement de mot de passe ou de droits, la désactivation ou la suppression du compte le suppriment au prochain envoi (utile pour un téléphone perdu). La clé privée VAPID est chiffrée en base et couverte par `npm run crypto:rotate`. `OLOGICOS_VAPID_SUBJECT` (`mailto:` ou `https:`) identifie votre serveur auprès des services push.

## Contribuer à Pocket depuis un module : `ui.pocket`
Le cœur ne connaît aucun module : tout passe par le manifeste.
```json
"ui": { "pocket": {
  "chat": true,
  "incidents": { "list": "/incidents?status=open", "ack": "/incidents/:id/ack" },
  "quickActions": [ { "id": "reboot", "tool": "mon_module_reboot", "label": "pocket.reboot", "icon": "play", "args": { }, "confirm": true } ]
} }
```
- `incidents.list` : `GET` relatif à `/api/modules/<id>` renvoyant `[{ id, title, severity: info|warning|error|critical, status, contextLine? }]` ; `incidents.ack` : `POST` avec le jeton `:id` (réservé admin/operator côté module). Toucher un incident ouvre le Workspace du module (s'il en a un) avec l'`id` dans le `prompt` de `useWorkspaceHandoff`.
- `quickActions[].tool` doit être un outil MCP **déclaré** du module (sinon le manifeste est refusé). Le navigateur n'envoie que `moduleId` + `actionId` à `POST /api/pocket/actions` : outil et arguments sont lus dans le manifeste, rôle admin/operator, confirmation (`confirmed: true`) exigée pour un outil `destructive: true` ou une action `confirm`, exécution via le runtime MCP (audit des outils non lecture seule). Sans `instanceId`, la première instance activée est utilisée. Les arguments fixes ne doivent contenir aucun secret.
- Dans un Workspace, `useIsPocket()` (`@ologicos/sdk`) indique la vue mobile (tiroirs, cibles tactiles).
