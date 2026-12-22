# windows

Supervision sans agent (WinRM ou SSH), une seule description de collecte. Recette de validation sur VM : `docs/modules/windows.md`.

- **Source unique** : `backend/telemetryScript.js` (pipelines de cmdlets en données). WinRM : PSRP via `ctx.connectors.winrm` ; SSH : rendu PowerShell par `renderScript()` sur stdin de `powershell.exe -Command -`.
- **JEA = `NoLanguage`** : aucune variable, hashtable ni scriptblock dans une section ; pourcentages/uptime/tris dans `collector.js`. Le `.psrc` déclare `ModulesToImport` ; **ne jamais utiliser `Select-Object -Property`** dans une section (proxy JEA).
- Ajouter cmdlet/paramètre/classe CIM/clé de registre ⇒ l'autoriser dans `ui/jeaScript.ts` (hôtes déjà préparés : réexécuter le script).
- Doublons à garder identiques (testés) : `PROTECTED_SERVICES` (`backend/validate.js` / `ui/jeaScript.ts`) ; corps des fonctions de mise à jour (`ui/jeaScript.ts` / `backend/updateFunctions.js`).
- Nom de service validé par `checkService()` avant tout usage (jokers de `-Name`, filtre WQL).
- Valeur vide du formulaire = défaut du manifeste : « endpoint standard » stocké `Microsoft.PowerShell`, « pas d'empreinte » stocké `none`.
- `windows.service.stopped` doit être dans `ALERT_TYPES` de `modules/incident-center/backend/classify.js`.
- **Mises à jour/redémarrage** (`backend/updates.js`) : verrou par instance. JEA : seules `Get-OlogicWindowsUpdates`, `Install-OlogicWindowsUpdates`, `Restart-OlogicComputer` visibles ; jamais `New-Object`, `Restart-Computer`, `shutdown.exe`. Lire le flux d'erreurs **avant** la sortie ; succès jugé sur `resultCode` (2 succès, 3 partiel, 4 échec, 5 interrompu). Outils MCP d'installation/redémarrage : `ctx.principal.role === 'admin'`.
- **Limites** : WUA distant (téléchargement/installation) non vérifié sur un vrai hôte ; WinRM NTLM seulement (HTTPS requis) ; SSH hors JEA (le compte doit lire CIM/journaux) ; tests = faux serveur WinRM.
