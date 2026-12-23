# sftp-server

Même modèle que `ftp-server` (voir son CLAUDE.md : instance = serveur, racine + sous-montages, `userFolder`, plafond `shareAccess`). Détail : `docs/serveur-sftp.md`.

- **Aucun `ssh2` ni socket ici** : protocole porté par la façade cœur `ssh-server/` (perm `ssh:serve` → `ctx.sshServer`) ; le module fournit `authenticate(...)` et `vfs(principal)` ; socket via `ctx.listeners.bindTcp` (`net:listen`).
- **VFS** (`backend/sftp/vfs.js`) : `resolvePath` borne `..` ; `target()` refuse racine/point de montage/lecture seule ; écriture = fichier temporaire 0600 borné par `maxFileMb`, envoyé à la fermeture. Erreurs de pilote → `SSH_FX_FAILURE` générique.
- **Auth** (jamais d'anonyme) : `users` (`accounts` secret + `accountKeys` clés publiques) ou `ologicos` (mot de passe portail via `ctx.users.verifyPassword` ; clés du profil `sshPublicKeys` via `ctx.users.resolve`). `allowedMethods` `both|password|publickey`. 2FA refusé (mot de passe ET clé) sauf `allowTwoFactor`. Verrouillage progressif (compte, IP) ; le sondage de clé est seulement journalisé.
- **Clé d'hôte** : `generated` (ed25519, `hostKeyPem` secret chiffré via `ctx.instances.update`, régénérable `POST /instances/:id/host-key`, événement `hostkey_changed`) ou `vault` (`ssh_key`). Empreinte exposée, clé privée jamais (logs, MCP, événements, GET).
- **Cœur** : sous-système SFTP seulement (shell, exec, pty, forwarding, agent refusés). Module **non délégable** (`ssh:serve` non pontée) : `satellite.supported: false`.
- **Tests** : `modules-pro/sftp-server/test/sftp-server.test.js` (client `ssh2` réel).
