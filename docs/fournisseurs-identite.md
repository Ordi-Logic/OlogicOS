# Fournisseurs d'identité externes (LDAP / Active Directory, OIDC)

Réservé aux éditions **Pro** et **Enterprise** (fonctionnalité de licence `external-auth`). Les comptes locaux restent toujours disponibles, y compris hors licence : un compte administrateur local sert de secours.

Administration : **Paramètres système → Fournisseurs d'identité** (admin seulement). Collection `identity_providers`, code dans `core/backend/src/auth/external/`.

## Fonctionnement
- **LDAP / AD** : l'écran de connexion propose un sélecteur de source ; `POST /api/auth/login` reçoit `providerId`. Flux : bind du compte de service → recherche de l'utilisateur (filtre à gabarit `{username}`, valeur **échappée** RFC 4515) → bind avec le DN trouvé sur une connexion distincte → lecture des groupes (`memberOf` ou recherche). Mot de passe vide refusé (bind anonyme), résultat ambigu refusé, LDAPS ou STARTTLS avec vérification du certificat par défaut (CA personnalisée possible).
- **OIDC** : Authorization Code + **PKCE (S256)**, `state` et `nonce` portés par un cookie court `httpOnly` (`ologicos_oidc`, 10 min). `GET /api/auth/oidc/:id/start` redirige vers le fournisseur ; `…/callback` valide l'ID token (signature JWKS, `iss`, `aud`, `exp`, `nonce`, `email_verified`), ouvre la session puis redirige vers `/` (en cas d'échec : `/?auth_error=<code>`). URI de redirection à déclarer : `<URL OlogicOS>/api/auth/oidc/<id>/callback` (`redirectBase` si l'adresse détectée derrière un proxy est incorrecte). Émetteur en HTTPS obligatoire (`allowHttp` réservé aux tests), cibles interdites bloquées (`integrations/net-guard.js`).
- Après authentification, la session est **identique** à celle d'un compte local (JWT 15 min + refresh rotatif, audit `auth.login.success|failure` avec `meta.provider`).

## Comptes (création au premier login — JIT)
- Fiche `users` avec `authSource = <id du fournisseur>`, `externalId` (DN en minuscules / `sub`), `passwordHash` non vérifiable : aucune connexion locale possible. Index unique `(authSource, externalId)`.
- **Aucune liaison automatique** à un compte local existant de même courriel (`409 account_conflict`) : évite le détournement d'un compte par un fournisseur.
- `autoCreate: false` → seuls les comptes déjà créés se connectent (`403 not_provisioned`).
- Rôle et groupes **resynchronisés à chaque connexion** depuis `groupMappings` (`match` = nom ou DN du groupe externe, insensible à la casse → `role` et/ou `groupId` OlogicOS) + `defaultRole` (`viewer`|`operator`) + `defaultGroupIds`. Aucun module n'est accordé directement (`allowedModules: []`) : passer par les groupes OlogicOS. Le rôle `admin` n'est attribuable que si `allowAdminMapping` est coché ; le dernier administrateur actif n'est jamais rétrogradé.
- Mot de passe, courriel, 2FA TOTP local et exigence « 2FA obligatoire pour les admins » ne s'appliquent pas aux comptes externes (MFA gérée par le fournisseur) : `409 external_account`.
- Désactiver un fournisseur coupe les sessions de ses comptes ; le supprimer suspend aussi les fiches.

## Sécurité
- Secrets (`bindPassword`, `clientSecret`) chiffrés AES-256-GCM (AAD `idp:<id>:<champ>`), masqués `********` en lecture, **jamais réutilisés si l'URL / le DN / l'émetteur / le client change** (`400 secret_required`), inclus dans `npm run crypto:rotate`.
- Réponses d'échec génériques (`invalid_credentials`) ; erreurs techniques réduites à des codes (`provider_unavailable`, `provider_misconfigured`). Rate-limit identique au login local.
- API admin (`requireRole('admin')`) : `GET/POST /api/system/identity-providers`, `PATCH/DELETE …/:id`, `POST …/test` et `…/:id/test` (retournent uniquement `{ ok, code?, userFound? }`). Création/modification/test : `402 LICENSE_FEATURE_REQUIRED` sans licence. `GET /api/auth/providers` (public) ne renvoie que `id`, `type`, `name` des fournisseurs actifs, et rien hors licence.

## Hors périmètre actuel
SAML 2.0, Kerberos/SPNEGO, synchronisation planifiée qui désactive les comptes disparus de l'annuaire, SCIM, désactivation du login local.
