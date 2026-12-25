# Authentification à deux facteurs (TOTP, Duo Mobile) & postes de confiance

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
Mot de passe perdu : la 2FA reste exigée après réinitialisation (`docs/recuperation-mot-de-passe.md`).

## Réglages (`system_settings.security`)
`trustedDeviceDays` (0 = désactivé, 7/14/30/90) · `require2faForAdmins` (admin sans 2FA : 403 `2fa_setup_required` hors `/api/auth/*`).

## Révocation des postes
Désactivation / réinitialisation du 2FA, changement de mot de passe (profil ou admin), suspension ou suppression du compte, déconnexion globale.

## Verrouillage par compte

Les échecs de code sont comptés par compte, quel que soit le défi ou l’adresse IP : 10 en 15 minutes ou 50 en 24 heures bloquent l’étape 2 (`429 too_many_attempts`) jusqu’à la sortie de la fenêtre. Une connexion réussie remet le compteur à zéro.

## Duo Mobile (Duo Push)

Second facteur **alternatif ou complémentaire** au TOTP, via l'**Auth API de Duo Security** (`core/backend/src/auth/duo.js`, signature v2 HMAC-SHA512, sans dépendance).

**Configuration (admin)** : Système → Général → *Duo Security* : hôte API (`api-xxxx.duosecurity.com` / `duofederal.com`, validé contre le SSRF), `ikey`, `skey`. La `skey` est chiffrée AES-256-GCM (`system:duo:skey`, couverte par `crypto:rotate`), masquée `********`, jamais réutilisée si l'hôte ou l'`ikey` change. Bouton « Tester » : `POST /api/system/duo/test`. Prérequis côté Duo : une application de type **Auth API**.

**Correspondance utilisateur ↔ Duo** : le `username` Duo est `String(user._id)` (stable, opaque ; un changement d'e-mail ne casse rien). L'e-mail n'est envoyé qu'en alias (`alias1`) pour la lisibilité de la console Duo. Pas de liaison à un compte Duo préexistant. État stocké dans `users.twoFactor.duo = { enabled, username, enrolledAt }`.

**Enrôlement (profil)** : `POST /api/auth/2fa/duo/setup` → `preauth` : `enroll` → QR d'activation (`mode: 'enroll'`) ; `auth` (identifiant déjà lié à un appareil, ex. ré-activation) → push de confirmation (`mode: 'push'`). `GET /api/auth/2fa/duo/status` (interrogation) finalise l'activation ; si Duo est le premier facteur, 8 codes de secours sont générés (affichés une fois). Les autres sessions sont révoquées. Désactivation : `POST /api/auth/2fa/duo/disable` (mot de passe + code TOTP ou de secours). Le code d'activation Duo est chiffré (`user:<id>:totp`) et purgé après usage.

**Connexion** : `POST /api/auth/login` renvoie `methods: { totp, duo }`. `POST /api/auth/login/2fa/duo` lance le push (`preauth` doit répondre `auth` ; `allow`/bypass n'est **pas** honoré), `GET /api/auth/login/2fa/duo/status?challengeToken=…&trust=0|1` interroge le résultat (le `txid` reste côté serveur). Le défi est à usage unique (`claim` atomique) ; un refus compte comme échec dans le verrouillage par compte. **Fail-closed** : Duo injoignable → 502 `duo_unavailable`, aucune session ; TOTP et codes de secours restent utilisables.

**Hors périmètre** : la révélation d'une entrée du coffre (`requireTotpForVaultReveal`) reste TOTP uniquement. Comptes externes (LDAP/OIDC) exclus.
