# Mon profil

Application du cœur (`core/frontend/src/apps/profile/`), ouverte depuis le menu utilisateur (en haut à droite) ou la section « Système » de la vue Pocket. Accessible à tout rôle connecté ; les Paramètres système (`apps/system/`) sont réservés à l'administrateur.

| Section | Contenu | Route |
| :--- | :--- | :--- |
| Identité | prénom, nom, nom d'affichage, titre, organisation, avatar (128 px, data-URL ≤ 64 Ko) | `PATCH /api/auth/profile` |
| Coordonnées | courriel (mot de passe actuel requis, autres sessions révoquées), cellulaire, téléphone | `PATCH /api/auth/profile` |
| Identifiants | identifiant OlogicOS (`username`), mot de passe OlogicOS, **mot de passe SMB** | `PATCH /api/auth/profile`, `PUT\|DELETE /api/auth/smb-password` |
| Préférences | langue, thème (dont personnalisé), fuseau horaire, formats date/heure | `PATCH /api/auth/me`, `PATCH /api/auth/profile` |
| Notifications | in-app, courriel, son, sévérité minimale | `PATCH /api/auth/profile` |
| Sécurité | 2FA TOTP, postes de confiance (voir `docs/2fa.md`) | `/api/auth/2fa/*` |

## Mot de passe SMB
Le cœur calcule le hash NT (`core/backend/src/auth/nthash.js`, MD4 en JS pur — OpenSSL 3 n'a plus MD4) et l'écrit **chiffré** sur la fiche utilisateur (`ntHash`, AAD `user:<id>:smb`), exactement comme `ctx.users.setNtHash`. Le module `smb-server` le lit via `ctx.users.getNtHash` : aucune communication profil → module. Exige le mot de passe OlogicOS actuel ; jamais affiché, relu, journalisé ni audité (seul `smbPasswordSet` est exposé). La rotation de clé (`crypto:rotate`) le couvre déjà. `nthash.js` est dupliqué de `modules/smb-server/backend/smb/crypto.js` (le cœur ne peut pas importer un module) : `nthash.test.js` fixe les mêmes vecteurs.

## État des préférences
`timezone`, `dateFormat`, `timeFormat` et `notifications` sont **enregistrés** par utilisateur et exposés par `/api/auth/me`. Leur application (formatage des dates dans l'interface, filtrage/envoi des alertes par utilisateur) reste à brancher.
