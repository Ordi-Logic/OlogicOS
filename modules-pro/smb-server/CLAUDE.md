# smb-server (Serveur SMB)

Partage SMB 2.1/3.0 ; chaque dossier = une source du gestionnaire de fichiers avec ses droits. Montage au nom vide = racine. Détail : `docs/serveur-smb.md`.

- **Aucun socket ici** : écoute via `ctx.listeners.bindTcp` ; `net` seulement pour valider des IP.
- **Sources** : `ctx.storage.open({ share: true, node }, ref)`, `node = instance.satelliteId ?? null`. Droit effectif = `min(droit du dossier, plafond shareAccess de la source)` ; invité en lecture seule sauf `allowGuestWrite`. Jamais d'écriture sans passer par le plafond `share`.
- **Moteur** (`backend/smb/`, JS pur, ne connaît ni `ctx` ni le cœur) : traitement **sériel** par connexion (ne pas paralléliser sans revoir `vfs`/`connection.js`) ; NTLMv2/MD4/RC4/AES-CMAC en JS (OpenSSL 3 sans MD4/RC4).
- **Chemins** : tout chemin client passe par `splitPath` (`..`, `.`, `:`, jokers, NUL, > 255 refusés) ; `lookup()` gère la casse par listage du parent.
- **Écriture** : `WRITE` dans un fichier temporaire 0600 (`createSpool`), envoyé au pilote à la fermeture ; coupure = écritures perdues ; `maxFileMb` borne. Pas d'oplocks, verrous réels, chiffrement SMB3, 3.1.1.
- **Authentification** : `guest` | `users` (NTLMv2 ; NTLMv1/anonyme refusés ; compte inconnu = même calcul) | `ologicos` (comptes locaux + comptes/groupes OlogicOS, perms `users:resolve` + `users:credential`). Hash NT dans la fiche utilisateur, défini UNIQUEMENT via « Mon profil » : **aucune route admin ne définit/retire le mot de passe d'un autre compte** (testé). Verrouillage progressif (compte, IP). Satellite : `ctx.users` ponté vers le maître (`setNtHash`/`clearNtHash` maître seulement).
- **Secrets** : `accounts` = champ `secret` ; hash NT calculés en mémoire, clair effacé. Jamais de mot de passe/preuve NTLM dans journaux, événements, audit, statut, MCP ; aucun outil MCP ne crée ni ne révèle de compte.
- **`userFolder`** : identifiant stable (`user-<id>`, `acct-<nom>`), jamais le login ni une saisie client ; création seulement en droit `write`.
- **Runtime** : job `sync` (10 s) seule voie d'application (+ route `apply`) ; port occupé/source injoignable = résultat `down`/`degraded`, jamais une exception ; changement de politique ferme les connexions.
- **Cluster** : `mounts` en `storageSources: true` (`SOURCE_NOT_ON_NODES`) ; disque local non synchronisé : préférer stockage réseau ou lecture seule en réplication.
- **Tests** : `modules-pro/smb-server/test/smb-server{,-runtime}.test.js` (vrai `smbclient`), `modules-pro/smb-server/backend/smb/crypto.test.js`.
