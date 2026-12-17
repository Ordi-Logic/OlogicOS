# Module `file-editor` (Éditeur de fichiers) — spécificités

- **Rôle** : édition en place des fichiers texte de `ctx.storage` (permission `storage:access`). Module `singleton`, sans configuration. Aucun droit propre : lecture/écriture décidées par le cœur, routes en `{ role }`, outil MCP toujours en `{ role, ai: true }`.
- **Ouverture depuis un autre module** : par `ui.fileOpener` du manifeste (extensions, noms, taille max) + `useFileOpener()` du SDK. Ne jamais importer ni nommer un autre module dans l'UI.
- **Écriture** (`backend/files.js`) : `baseHash` (SHA-256 des octets lus) vérifié sous verrou avant d'écrire → `409 CONFLICT` ; `create` refuse d'écraser ; `force` seulement après confirmation de l'utilisateur.
- **Fidélité** : BOM conservé, CRLF converti en LF à l'édition seulement s'il est uniforme (`ui/lib/eol.ts`). UTF-8 strict, 5 Mo max (`MAX_BYTES` et `ui.fileOpener.maxBytes` vont de pair).
- **Backend sans dépendance npm** (l'image Docker n'installe pas celles des modules au runtime). CodeMirror, `yaml`, `jsonc-parser`… sont des dépendances d'UI, compilées dans le build frontend.
- **Tests** : `npm test -w @ologicos/module-file-editor`, UI dans `ui/file-editor.test.tsx`, parcours dans `core/frontend/e2e/file-editor.spec.ts`, CSP dans `e2e/prod.spec.ts`.
- Doc : `docs/editeur-de-fichiers.md`.
