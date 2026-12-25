# Module windows — recette de validation (déport de modules-pro/windows/CLAUDE.md)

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
13. Après mise à jour du module, réexécuter le script de préparation. Sans cela, les nouveaux onglets affichent « Fonction absente sur l'hôte ».
14. « Tâches planifiées » : créer une tâche `cmd /c exit 1`, la lancer : échec affiché et alerte. La remettre à `exit 0`, relancer : rétablissement. Activer et désactiver.
15. « Sécurité » : comparer Defender, pare-feu, BitLocker et administrateurs à la console Windows ; saisir un mauvais mot de passe et vérifier le total des échecs. Désactiver un profil de pare-feu : alerte.
16. « Processus et sessions » : arrêter un `notepad` ; `lsass` doit être refusé. Ouvrir une session RDP : elle apparaît « Bureau à distance » ; la déconnecter puis la fermer. Vérifier aussi sur un Server Core.
17. « Santé et certificats » : disques physiques (hôte physique) et certificats de `Cert:\LocalMachine\My`, dont un expirant sous 30 jours.
18. Sur un hôte Hyper-V : démarrer, arrêter, couper, point de contrôle ; VM surveillée arrêtée = alerte. Sur un hôte sans le rôle : pas d'onglet.
19. Éteindre l'hôte : « Hors ligne » dès la collecte suivante, alerte au troisième échec.

