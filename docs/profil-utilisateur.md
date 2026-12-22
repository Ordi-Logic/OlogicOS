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
Le cœur calcule le hash NT (`core/backend/src/auth/nthash.js`, MD4 en JS pur — OpenSSL 3 n'a plus MD4) et l'écrit **chiffré** sur la fiche utilisateur (`ntHash`, AAD `user:<id>:smb`), exactement comme `ctx.users.setNtHash`. Le module `smb-server` le lit via `ctx.users.getNtHash` : aucune communication profil → module. Exige le mot de passe OlogicOS actuel ; jamais affiché, relu, journalisé ni audité (seul `smbPasswordSet` est exposé). La rotation de clé (`crypto:rotate`) le couvre déjà. `nthash.js` est dupliqué de `modules-pro/smb-server/backend/smb/crypto.js` (le cœur ne peut pas importer un module) : `nthash.test.js` fixe les mêmes vecteurs.

## Fuseau horaire et formats de date/heure
`core/frontend/src/i18n/regional.ts` (installé dans `main.tsx`) enveloppe `Date.prototype.toLocaleString|DateString|TimeString` : le fuseau (`timezone`) et les formats (`dateFormat` `dmy|mdy|ymd`, `timeFormat` `24h|12h`) de l'utilisateur sont les valeurs **par défaut** de tout l'affichage, modules compris (ils n'importent que le SDK). Appel sans option = format complet de l'utilisateur ; avec options = fuseau injecté et cycle horaire imposé si l'appelant ne fournit ni `timeZone`, ni `hour12`/`hourCycle`. Réglages « Automatique » = comportement natif. Un composant déjà affiché se met à jour à son prochain rendu (horloge, rafraîchissements périodiques).

## Notifications personnelles
Préférences `notifications` : `inApp`, `email`, `sound`, `minSeverity` (`info|warning|error|critical`).
- **À l'écran** (`store/notifications.ts › wantsNotification`, appliqué dans `App.tsx`) : `inApp` coupe cloche et toasts ; la sévérité doit atteindre le seuil ; `sound` joue un bip WebAudio (silencieux si le navigateur bloque l'audio avant un geste).
- **Courriel** (`core/backend/src/system/user-alerts.js`) : chaque utilisateur avec `email` activé reçoit à son adresse les événements `warning`+ qu'il a le droit de voir (`allowedModules`, instances privées via `canSee`) et dont la sévérité atteint son seuil (jamais d'`info`). Envoi par l'instance courriel par défaut du hub d'intégrations (`facadeFor('system').email`) ; sans instance configurée, l'envoi échoue silencieusement (code générique journalisé). Texte = type d'événement + module seulement, jamais le payload. Anti-tempête : 1 courriel par (utilisateur, type, instance) et par 5 min. Les événements `core.integration.*` sont exclus (pas de boucle). Liste des abonnés mise en cache 30 s, invalidée à chaque enregistrement de profil.
- Distinct de `system/notify.js` (alerte globale `core.*` vers le canal par défaut, réglée dans Paramètres système).
