# ftp-server (FTP / FTPS)

FTP passif + FTPS explicite. Racine `/` facultative + sous-montages (≤ 4 niveaux) vers d'autres sources (droits, comptes, `userFolder` propres). Calqué sur `smb-server` (sources, plafond `shareAccess`, `userFolder`, runtime, cluster : mêmes règles). Détail : `docs/serveur-ftp.md`.

- **Aucun socket ici** : contrôle ET ports passifs via `ctx.listeners.bindTcp`. `backend/pasv.js` lie un port de la plage à la demande, UNE connexion, depuis l'IP du contrôle seulement, puis le délie : ne jamais lier un port passif ailleurs. `node:tls` enveloppe seulement un socket fourni par le cœur.
- **Moteur** (`backend/ftp/`, JS pur) : commandes en **traitement sériel** (ABOR hors file) ; `resolvePath` borne `..` à la racine ; `rename()` refuse d'un montage à l'autre ; toute écriture hors du plafond `share` interdite.
- **Sécurité** : `PORT`/`EPRT` refusés (502, anti-bounce) ; `tlsMode=required` refuse `USER/PASS` avant TLS et données sans `PROT P` (522) ; données = même IP que le contrôle ; ligne > 4 Ko ou > 50 commandes = fermeture ; 5 échecs = 421 ; erreurs de pilote jamais renvoyées (451 générique).
- **Authentification** : `guest` (lecture seule sauf `allowGuestWrite`) | `users` (secret `accounts`, comparaison à temps constant) | `ologicos` (mot de passe portail vérifié par le cœur : `ctx.users.verifyPassword`, perm `users:verify` ; inactif/sans mot de passe/2FA refusé sauf `allowTwoFactor` ; `reason` au journal admin seulement ; 4 argon2 simultanés max). Verrouillage progressif. Mot de passe jamais dans journaux/événements/statut/MCP ; aucun outil MCP ne crée ni ne révèle de compte. Satellite : `ctx.users` ponté vers le maître.
- **TLS** : `tlsSource` `vault` (certificat) ou `selfsigned` (`selfsigned.js`, chiffré AAD `ftpcert:<id>`, en mémoire sur satellite) ; `TLSv1.2` minimum ; alerte `cert_expiring` à 14 j.
- **Écriture** : `STOR`/`APPE` via fichier temporaire 0600 borné par `maxFileMb` ; `REST` pour `RETR` seulement.
- **Plage passive** : `passiveMinPort`–`passiveMaxPort` (≥ 1024, ≤ 1000 ports) ; Docker : publier la plage ; NAT : `publicHost`.
- **Tests** : `modules-homelab/ftp-server/test/ftp-server.test.js` (face à `basic-ftp`), `module-loader/users-verify.test.js`.
