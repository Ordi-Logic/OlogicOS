# Authentification à deux facteurs (TOTP) & postes de confiance

## Principe
- TOTP RFC 6238 (SHA-1, 6 chiffres, pas de 30 s, tolérance ±1 pas, anti-rejeu par `twoFactor.lastStep`), implémentation native (`core/backend/src/auth/totp.js`).
- Secret chiffré AES-256-GCM (AAD `user:<id>:totp`) dans `users.twoFactor.secretEncrypted` ; couvert par `npm run crypto:rotate`. Jamais renvoyé, journalisé ni audité.
- 8 codes de secours `XXXX-XXXX` à usage unique, stockés en SHA-256, affichés une seule fois à l'activation.

## Connexion
1. `POST /api/auth/login` : si 2FA actif et pas de cookie `ologicos_trusted_device` valide → `{ requires2FA, challengeToken, trustedDeviceDays }` (JWT 5 min `scope:'2fa_pending'`, refusé par toutes les routes API et Socket.io). Aucun refresh cookie n'est posé.
2. `POST /api/auth/login/2fa` `{ challengeToken, code, trustDevice }` : 5 tentatives max par défi (collection `auth_2fa_challenges`, TTL 5 min), usage unique, + rate-limit IP.
3. `trustDevice` : jeton aléatoire 32 octets, SHA-256 dans `user_trusted_devices`, cookie `HttpOnly; SameSite=Strict; Secure (COOKIE_SECURE); path=/api/auth`.

## Routes (utilisateur courant)
`POST /api/auth/2fa/setup` · `verify-setup` · `disable` (mot de passe + code) · `GET|DELETE /api/auth/2fa/trusted-devices[/:deviceId]`.
Admin : `POST /api/system/users/:id/reset-2fa` (audité).

## Réglages (`system_settings.security`)
`trustedDeviceDays` (0 = désactivé, 7/14/30/90) · `require2faForAdmins` (admin sans 2FA : 403 `2fa_setup_required` hors `/api/auth/*`).

## Révocation des postes
Désactivation / réinitialisation du 2FA, changement de mot de passe (profil ou admin), suspension ou suppression du compte, déconnexion globale.

## Verrouillage par compte

Les échecs de code sont comptés par compte, quel que soit le défi ou l’adresse IP : 10 en 15 minutes ou 50 en 24 heures bloquent l’étape 2 (`429 too_many_attempts`) jusqu’à la sortie de la fenêtre. Une connexion réussie remet le compteur à zéro.
