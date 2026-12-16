# Module `windows`

Supervision sans agent de Windows Server et de postes Windows. Deux transports, une seule description de collecte.

## Architecture
- `backend/telemetryScript.js` est la **source unique** de ce qui est exécuté sur l'hôte : des pipelines de cmdlets en données.
  - WinRM : envoyés en PSRP structuré par `ctx.connectors.winrm` (`core/backend/src/connectors/winrm/`).
  - SSH : rendus en PowerShell par `renderScript()` et passés sur stdin de `powershell.exe -Command -`.
- Un endpoint JEA est en `NoLanguage` : **aucune variable, hashtable ni scriptblock** dans une section. Pourcentages, uptime et tris se font dans `collector.js`.

## Invariants
- Constatés sur un vrai endpoint JEA (PowerShell 5.1) : le `.psrc` doit déclarer `ModulesToImport` (sinon `CommandNotFoundException` sur les cmdlets visibles), et `Select-Object` y est un proxy dont `-Property` n'accepte que les propriétés de `Get-Command` : **ne jamais l'utiliser dans une section**.
- Ajouter une cmdlet, un paramètre, une classe CIM ou une clé de registre impose de l'autoriser dans `ui/jeaScript.ts`, et les hôtes déjà préparés doivent réexécuter le script.
- `PROTECTED_SERVICES` existe en deux exemplaires (`backend/validate.js`, `ui/jeaScript.ts`) ; un test vérifie qu'ils sont identiques.
- Un nom de service est validé par `checkService()` avant tout usage : il part dans `-Name` (qui accepte les jokers) et dans un filtre WQL.
- Une valeur vide dans le formulaire serait remplacée par le défaut du manifeste : « endpoint standard » est stocké `Microsoft.PowerShell`, « pas d'empreinte » est stocké `none`.
- `windows.service.stopped` est déclaré dans `ALERT_TYPES` de `modules/incident-center/backend/classify.js` (« stopped » n'est pas un mot d'alerte générique).

## Mises à jour et redémarrage
- `backend/updates.js` porte toute la logique (routes, job `updates`, outils MCP). Un verrou par instance couvre recherche, installation et redémarrage.
- En JEA, seules trois fonctions fixes sont visibles : `Get-OlogicWindowsUpdates`, `Install-OlogicWindowsUpdates`, `Restart-OlogicComputer`. Ne jamais rendre visibles `New-Object`, `Restart-Computer` ou `shutdown.exe`.
- Leurs corps existent en deux exemplaires (`ui/jeaScript.ts`, et `backend/updateFunctions.js` pour SSH) ; un test vérifie qu'ils sont identiques.
- Lire le flux d'erreurs **avant** la sortie : en PowerShell 5.1 un tableau vide ne produit rien, et une recherche en échec dans `Install-…` annonce `resultCode = 2`.
- Le résultat d'une installation se juge sur `resultCode` (2 succès, 3 succès partiel, 4 échec, 5 interrompu) : `installed` compte les correctifs tentés, pilotes compris.
- Les outils MCP d'installation et de redémarrage exigent `ctx.principal.role === 'admin'`.

## Limites connues
- WUA : Microsoft documente le refus du téléchargement et de l'installation pour les appelants distants. **Non vérifié sur un vrai hôte**, en JEA comme en SSH : voir la recette, étapes 8 et 9. Repli envisagé : tâche planifiée SYSTEM.
- WinRM : NTLM (schémas `Negotiate` / `NTLM`) uniquement, pas de Kerberos. Pas de chiffrement de message NTLM : HTTPS est requis, sauf hôte autorisant le trafic en clair.
- SSH ne passe pas par JEA : le compte doit lui-même avoir le droit de lire CIM et les journaux.
- Les tests utilisent un faux serveur WinRM et des fixtures synthétiques. Ils ne remplacent pas la recette ci-dessous sur un vrai Windows.

## Recette sur une VM Windows
1. Ouvrir le port TCP 5986, générer le script depuis la modale d'instance, l'exécuter en administrateur **depuis la console** (il redémarre WinRM).
2. « Tester la connexion » en WinRM avec `svc_ologicos` et `OlogicOS-Monitoring`, puis épingler l'empreinte.
3. Attendre une collecte : CPU, RAM, lecteurs, services, événements et processus doivent être renseignés.
4. Redémarrer `Spooler` depuis l'onglet Services.
5. Tenter d'arrêter `WinDefend` : refus attendu. Vérifier aussi côté JEA : `Invoke-Command -ComputerName <hôte> -UseSSL -ConfigurationName OlogicOS-Monitoring -Credential svc_ologicos -ScriptBlock { Stop-Service -Name WinDefend }` doit échouer.
6. Couper la VM : après 3 collectes en échec, `windows.host.offline` ; la rallumer : `windows.host.online`.
7. Refaire 2 et 3 en transport SSH (OpenSSH Server installé, clé Ed25519 du coffre).
8. Snapshot de la VM, puis onglet « Mises à jour Windows » : la recherche doit lister les mêmes correctifs que Windows Update.
9. Installer sans redémarrage automatique : `resultCode` 2 ou 3. Un `E_ACCESSDENIED` ici = limitation WUA à distance. Refaire avec la case de redémarrage cochée.
10. « Redémarrer » : la réponse revient, puis la VM redémarre environ 15 s plus tard.
11. Pendant une installation, un second lancement (autre onglet) doit répondre « déjà en cours ».
12. En session JEA, `New-Object -ComObject Microsoft.Update.Session` et `Restart-Computer` doivent échouer.
