---
paths:
  - "core/frontend/**"
  - "modules*/*/ui/**"
---

# Référence Frontend — OlogicOS, SDK & Composants de Module

## 1. Architecture & Isolation
- **Découverte à la compilation :** `core/frontend/src/registry` scanne `@modules/[!_]*/…` via `import.meta.glob` (alias `@modules` = `/modules`, plus `@modules-homelab`, `@modules-pro`, `@modules-enterprise` ; `OLOGICOS_MODULES_DIR` (tests E2E) remplace `@modules` et vide les autres). Le motif `[!_]*` exclut `_template` (ne pas utiliser `!@modules/_template/**` avec un alias). Ajouter un module nécessite une recompilation.
- **Import unique autorisé dans `modules*/*/ui/` :** `@ologicos/sdk`. Aucun import relatif vers `core/frontend/src/*`.
- **Isolation par `ErrorBoundary` :** Chaque composant de module est encapsulé ; un plantage module n'affecte jamais le bureau OlogicOS.
- **Sécurité & Session :**
  - Jeton d'accès JWT en mémoire uniquement (jamais `localStorage`), renouvellement *single-flight* via cookie `httpOnly`.
  - Les secrets ne sont jamais pré-remplis dans les formulaires (`"********"` n'est pas une valeur envoyable).
  - Aucun proxy HTTP générique depuis le navigateur (risque SSRF) : passer par les routes backend `/api/modules/<id>/…`.

---

## 2. API `@ologicos/sdk`
- **Réseau & Temps réel :**
  - `apiFetch`, `apiDownload(path) → { blob, filename }` (fichiers binaires authentifiés : PDF, HTML…), `ApiError`
  - `useModuleEvents(moduleId, instanceId?, handler)` (événements publics du bus Socket.io)
  - `useUserEvents(moduleId, handler)` (événements privés `ctx.realtime.emitToUser`)
  - `sendModuleMessage(moduleId, type, payload)` (messages client → serveur `realtime:session`)
- **État & Navigation OlogicOS :**
  - `useInstances`, `useModules`
  - `useAuthRole(roles)` (conditionnement d'affichage uniquement ; le serveur reste seul juge des permissions)
  - `useOpenInstanceCreator()(moduleId, { name?, config? })` : ouvre la fenêtre de configuration du module sur la modale « Ajouter une instance » pré-remplie (admin uniquement ; les secrets ne sont jamais pré-remplis ; l'enregistrement reste validé par le serveur : manifeste, quota de licence).
  - `useOpenWorkspace()` / `useWorkspaceHandoff(moduleId, handler)` (permet à un Widget d'ouvrir le Workspace de son module avec `{ instanceId, prompt, file, app }` ; file d'attente par module, chaque message consommé une seule fois).
  - `useAppDeployer()` → `{ open(moduleId?) } | null` : ouvre le catalogue d'applications (module déclarant `ui.appDeployer`), qui reçoit `app` par `useWorkspaceHandoff`.
  - `useFileOpener()` → `{ canOpen(name, size), open(storage, path) } | null` (module déclarant `ui.fileOpener`) ; `useWorkspaceCloseGuard(moduleId, message | null)` (confirmation avant fermeture de la fenêtre).
- **Composants UI & Utilitaires :**
  - `IntegrationPicker` (`category`, `multiple`, `value` ids, `onChange`) et `useIntegrationOptions(category)` : instances du hub d'intégrations (id/nom/driver, sans config) ; `InstancePicker`, `Modal`, `HudPanel`, `StatusDot`, `Sparkline`, `Meter`, `Button`, `IconButton`, `inputClass`, `Icon`
  - `useVaultBindings(instance)` et `CredentialSourcePicker` (`vault`) : choix « identifiant local / coffre-fort » dans un `Settings.tsx` dont le module déclare `instanceConfig.credentialSlots` (masquer les champs où `vault.covers(champ)`, étaler `vault.payload()` à l'enregistrement et `vault.testPayload()` au test de connexion). Inerte hors de la modale d'instance du cœur. Détails : `docs/coffre-fort.md`.
  - `tm(moduleId, key, fallback)` (résolution des clés i18n du manifeste)
  - `Markdown` (GFM sécurisé : HTML brut ignoré, liens `http(s)` / `mailto` uniquement).

---

## 3. Contrat des Composants d'un Module
- **`Widget.tsx` :** Props `{ instanceId?, instanceIds?, mode: 'single' | 'aggregate', compact?, variant? }`.
  - Encapsulé par `core/frontend/src/shell/widgets/ModuleWidgetWrapper.tsx`.
  - **`Widget.tsx` reçoit toujours un `instanceId` valide en `mode: 'single'`** : ne pas coder de boucle multi-instances dans le widget. Le cœur gère nativement les modes `single`, `stacked` (`compact: true`), `carousel` (auto-play, pause au survol/focus, pastilles d'alerte) et `auto` (liste si `h ≥ max(minStackedHeight, nbInstances)`, sinon carrousel).
  - Seul `mode: 'aggregate'` (si `ui.widget.supportsAggregate: true` dans `module.json`) délègue une liste `instanceIds` au module.
  - Options configurables dans `module.json` (`ui.widget`) : `supportsAggregate`, `defaultMultiInstanceMode`, `minStackedHeight` (défaut `3`), `variants` (modèles choisis à l'ajout ou depuis l'engrenage du widget ; libellés `widgetVariants.<id>` ; `variant` absent = standard ; mono-instance, sauf `supportsAggregate: true` sur le modèle ; `docs/creer-un-module.md`).
- **`Workspace.tsx` :** Props `{ initialInstanceId? }`. Application complète dans une fenêtre OlogicOS.
- **`Settings.tsx` :** Props `{ moduleId, instance?, onClose }`. Utilisé uniquement si `autoGenerateFromSchema: false` dans `module.json`.

---

## 4. i18n, Thèmes & Tests
- **i18n :** `locales/{fr,en}.json` fusionnés dans i18next sous le namespace `mod:<moduleId>` (`useTranslation('mod:<id>')`). Un module ne peut pas écraser les clés du cœur.
- **Aide :** `help/{fr,en}.md`, chargée à la demande (icône « ? » de la fenêtre et de Pocket). Mêmes titres dans les deux langues (À quoi sert ce module, Mise en route, Fonctionnalités, Configuration, Dépannage), libellés exacts de l'interface, pas de HTML (les `<…>` entre accents graves). La section « Référence » (champs, alertes, tâches, événements, outils IA) est générée depuis `module.json` : ne pas la recopier. Test : `registry/modules-help.test.ts`.
- **Thèmes (`data-theme` ∈ `ologicos-dark | ologicos-light | custom`) :**
  - Interdiction absolue de couleurs hexadécimales (`#...`) dans le JSX/CSS d'un module.
  - Utiliser les classes sémantiques : `bg-hud-surface`, `text-hud-primary`, `text-hud-muted`, `border-hud-border`, `border-hud-accent`, `shadow-hud-glow`, `text-hud-ok`, `text-hud-warn`, `text-hud-danger`.
- **Tests Frontend :**
  - Unitaires / composants : `npm test -w @ologicos/frontend` (Vitest + jsdom).
  - E2E : `npm run test:e2e -w @ologicos/frontend` (Playwright ; prérequis système : `npx playwright install chromium` et `npx playwright install-deps chromium`).
---

## 5. Bureaux virtuels & mode Kiosque (cœur, non exposé aux modules)
- 1 à 8 bureaux par utilisateur (collection `user_desktops`, routes `/api/desktops`, compare-and-set sur `rev`, migration paresseuse de `users.desktopLayout` en « Principal / NOC »). Bureau actif et préférences kiosque : `localStorage` de l'appareil.
- `store/desktop.ts` (bureaux ; `widgets` = bureau actif), `store/desktopSync.ts` (autosave par bureau), `store/windows.ts` (`desktopId`, `sticky`) : les fenêtres hors bureau actif sont **masquées, jamais démontées** (terminaux xterm, flux Co-Pilot). Un widget n'a rien à faire : `Widget.tsx` reste inchangé.
- Alertes inter-bureaux : `store/desktopAlerts.ts` (événements `warning`+, levés par `*recovered*`, plus état des instances ; acquittement local).
- Raccourcis `Ctrl+Alt+←/→` et `Ctrl+Alt+1..8` (ignorés dans `.xterm`). Nuances de bureau : `data-accent` dans `themes.css` (seul endroit où des hex sont permis).
- Verrouillage (`docs/verrouillage.md`) : entrer en Kiosque se fait par `startKiosk` (`auth/lock.ts`), jamais par `useKiosk.enter` seul (le serveur doit verrouiller la session).
- Kiosque : `?kiosk=true&cycle=true&interval=20` (5–600 s), `shell/kiosk/*` (bandeau, rotation avec pause à l'activité, verrou optionnel sur alerte critique, Screen Wake Lock : HTTPS ou localhost requis). Tests : `store/desktops.test.ts`, `shell/kiosk/kiosk.test.tsx`, `shell/dock/desktops.test.tsx`, `e2e/desktops.spec.ts`, backend `desktops/desktops.test.js`.
