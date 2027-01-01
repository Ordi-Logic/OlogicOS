# Coffre-fort d'identifiants

Une entrée chiffrée, N instances qui s'y réfèrent : le mot de passe d'un compte partagé se change à un seul endroit.
Application **Coffre-fort** du bureau (administrateurs et opérateurs).

## Types d'entrées

| Type | Contenu |
|---|---|
| `username_password` | utilisateur, mot de passe, TOTP (facultatif) |
| `ssh_key` | utilisateur, clé privée, clé publique, phrase secrète (facultative) |
| `api_token` | jeton, secret de jeton (facultatif), nom d'en-tête (facultatif) |
| `snmp_v3` | utilisateur, protocole et clé d'authentification, protocole et clé de chiffrement |
| `certificate` | certificat PEM, clé privée PEM, phrase secrète (facultative) |
| `secure_note` | texte libre (ex. URI MongoDB complète) |
| `totp` | clé TOTP, compte et émetteur (facultatifs) |

## TOTP

La clé (`totpSecret`, Base32) est accompagnée de l'algorithme (SHA1, SHA256, SHA512), du nombre de chiffres (6 à 8) et de la
période (5 à 300 s, 30 par défaut). Saisie à la main, par lien `otpauth://totp/…` ou par image de QR code (fichier ou collage,
lue dans le navigateur, jamais envoyée). HOTP et l'export `otpauth-migration://` de Google Authenticator ne sont pas pris en charge.

`POST /api/vault/credentials/:id/totp` renvoie le code courant, jamais la clé. **Toute personne qui peut utiliser l'entrée
(Blind-Use compris) peut l'obtenir.** Chaque demande est auditée (`TOTP_CODE`), et sans journal aucun code n'est donné. Le
réglage « code 2FA pour révéler » ne s'applique qu'à la révélation, qui montre la clé. L'interface ne renouvelle pas le code
automatiquement.

Sur `username_password`, le champ `totp` de l'API ajoute ou remplace (objet), retire (`null`) ou conserve (absent) le TOTP :
une rotation du mot de passe ne l'efface pas. Les modules et les outils MCP n'utilisent pas le TOTP.

## Chiffrement

Chaque entrée de `system_vault_credentials` a sa propre clé de données (DEK, 32 octets aléatoires). Le contenu secret est
chiffré en AES-256-GCM avec la DEK, et la DEK avec la clé maître. Les données authentifiées (AAD) contiennent l'id et le
type de l'entrée : un chiffré recopié dans une autre entrée ne s'ouvre pas.

`npm run crypto:rotate` ré-enveloppe les DEK ; le contenu n'est pas rechiffré.

## Droits

| | admin | opérateur autorisé à révéler | opérateur, Blind-Use | viewer |
|---|---|---|---|---|
| Voir les métadonnées | oui | oui | oui | non |
| Révéler / copier | oui | oui | non | non |
| Attacher à une instance | oui | si la cible est autorisée | si la cible est autorisée | non |
| Modifier / tourner / supprimer | oui | ses propres entrées | non | non |
| Changer les droits d'accès | oui | non | non | non |

Une entrée qu'un opérateur ne peut pas voir répond `404`.

**Cibles autorisées.** Attacher un identifiant à une instance revient à l'envoyer à l'hôte de cette instance. Un opérateur ne
peut donc attacher une entrée qui n'est pas la sienne que si tous les hôtes de l'instance figurent dans
`accessControl.allowedTargets` (noms d'hôte, adresses IP ou plages CIDR, sans résolution DNS). Liste vide : aucun opérateur.

## Propriété et visibilité

Chaque entrée appartient à son créateur (`ownerId`) et a une visibilité :

- **Privée** (défaut à la création) : visible uniquement par son propriétaire et les administrateurs ; pour les autres, elle répond `404`.
- **Partagée** : visible et utilisable des autres selon `accessControl` (Blind-Use, révélation). Passer une entrée en partagé active le Blind-Use
  pour les opérateurs si l'accès ne leur est pas déjà ouvert. Un `accessControl` qui ouvre l'accès aux opérateurs vaut partage.

Seul le propriétaire ou un administrateur change la visibilité (audit `VISIBILITY_CHANGE`). Les entrées existantes sont migrées en « partagé ».

**Instance partagée + identifiant privé** : autorisé. Le système (jobs, MCP, satellites) ouvre toujours l'identifiant ; les autres utilisateurs
utilisent l'instance sans voir ni libellé, ni valeur, ni pouvoir le lier à leurs propres instances. Seul le propriétaire de l'instance
(ou un admin) peut changer son hôte, donc rediriger le secret.

**Suppression d'un utilisateur** : ses entrées du coffre et ses instances passent à l'administrateur qui supprime le compte (visibilité conservée,
aucune instance interrompue) ; ses bureaux, personnels, sont supprimés. Les nombres sont tracés dans l'audit `users.delete`.

## Lier une instance

- **Administrateur** : dans le formulaire de l'instance, « Depuis le Coffre-Fort OlogicOS ».
- **Opérateur** : bouton cadenas sur la ligne de l'instance ; il ne change que la liaison, et ne peut pas détacher.
- Les secrets locaux de l'emplacement sont effacés à la liaison. Revenir à un identifiant local demande de les ressaisir.
- Si l'hôte, l'URL ou le port de l'instance change, la liaison doit être reconfirmée dans la même sauvegarde.
- Une entrée référencée par une instance, **même désactivée**, ne peut pas être supprimée (`409 CREDENTIAL_IN_USE`).

## Rotation d'un secret

Modifier le secret d'une entrée l'applique à toutes les instances liées : l'état en mémoire des modules est libéré et les
jobs des instances actives sont relancés. Le nouveau secret est refusé s'il est incompatible avec une des instances liées.
Les sessions SSH interactives déjà ouvertes ne sont pas coupées.

## Certificats gérés par un module

Un module peut tenir des entrées `certificate` à jour (champ `managedBy`), sans accès au reste du coffre :

- `certificates:publish` → `ctx.certificates.publish({ id?, label, certificatePem, privateKeyPem, expiresAt, ownerId, visibility })`, `remove(id)`. Seules ses propres entrées ; un renouvellement se propage aux instances liées comme une rotation ; la suppression d'une entrée utilisée est refusée.
- `certificates:consume` → `ctx.certificates.list()`, `resolve(id)`, `onChange(fn)` : entrées gérées **et partagées** seulement (`resolve` rend la clé privée, usage backend).

Passer une entrée gérée en « privée » la retire des consommateurs (Traefik) ; les instances qui l'ont déjà liée la gardent.

## HTTPS de l'interface

Un administrateur choisit une entrée `certificate` (`PUT /api/system/https { certificateId }`, ou module Certificats). OlogicOS écoute alors aussi en HTTPS sur `OLOGICOS_HTTPS_PORT` (3443) et recharge le certificat à chaque rotation. Le port HTTP reste ouvert. Sur une connexion TLS directe, les cookies de session portent un nom distinct (`…_tls`) et sont `Secure`.

## Révélation et audit

`POST /api/vault/credentials/:id/reveal` est la seule route qui renvoie un secret enregistré (`…/totp` ne rend qu'un code éphémère). La ligne d'audit est écrite avant la
réponse : si le journal est indisponible, rien n'est révélé. Le réglage *Paramètres système → Sécurité → Exiger un code 2FA
pour révéler un secret du coffre-fort* (`security.requireTotpForVaultReveal`) ajoute un code TOTP.

Le journal (`system_vault_audit`, onglet « Journal d'audit », administrateurs) trace `REVEAL`, `CREATE`, `UPDATE`, `DELETE`,
`GENERATE`, `ATTACH`, `TEST`, avec utilisateur, entrée, date, adresse IP et résultat. Jamais de valeur.

## Expiration

Une vérification quotidienne émet `core.vault.credential_expiring` (dans les `rotationReminderDays` jours, 14 par défaut),
`core.vault.credential_expired`, puis `core.vault.credential_restored` après renouvellement. Les deux premiers ouvrent un
incident dans le centre d'incidents. Les événements portent l'id, le libellé et la date, rien d'autre.

## API

| Route | |
|---|---|
| `GET /api/vault/credentials` | entrées visibles, sans secret, avec `usageCount` |
| `GET /api/vault/credentials/:id/usage` | instances liées |
| `POST /api/vault/credentials` | création |
| `PUT /api/vault/credentials/:id` | métadonnées ; `secretPayload` complet = rotation |
| `DELETE /api/vault/credentials/:id` | suppression si inutilisée |
| `POST /api/vault/credentials/:id/reveal` | `{ totpCode? }` |
| `POST /api/vault/generate` | `{ kind: 'password', length, charsets }` ou `{ kind: 'ssh_key', algorithm: 'ed25519' \| 'rsa' }` |
| `GET /api/vault/audit` | admin |
| `PUT /api/instances/:id/vault-bindings` | `{ vaultBindings: { <slot>: <id> } }`, admin et opérateur |

`POST` et `PATCH /api/instances` acceptent aussi `vaultBindings` (`null` = détacher).

## MCP

- `vault_list_references` (lecture seule) : `id, label, type, folder, usernamePreview, usageCount, expiresAt`.
- `core_create_instance` accepte `vaultBindings` (des ids uniquement). Si la cible n'est pas dans les `allowedTargets` de
  l'entrée, l'instance est créée en brouillon désactivé.
- Aucun outil ne révèle, ne génère ni ne modifie une entrée.

## Rendre un module compatible

1. Déclarer les emplacements dans `module.json` :

```json
"instanceConfig": {
  "credentialSlots": [{
    "id": "ssh",
    "label": { "fr": "Accès SSH", "en": "SSH access" },
    "accepts": [
      { "type": "username_password", "map": { "username": "username", "password": "password" }, "set": { "authType": "password" } },
      { "type": "ssh_key", "map": { "username": "username", "privateKey": "privateKey" }, "set": { "authType": "privateKey" } }
    ]
  }],
  "schema": []
}
```

`map` associe une clé de l'entrée à un champ du schéma (une clé sensible doit viser un champ secret), `set` force des champs
non secrets, `requires` restreint les valeurs acceptées et `values` les traduit. Un champ n'appartient qu'à un seul emplacement.

2. Rien à faire côté backend : `ctx.getInstance()` renvoie la configuration résolue.
3. Avec `SchemaForm` (formulaire généré), rien à faire côté UI. Avec un `Settings.tsx` sur mesure :

```tsx
import { CredentialSourcePicker, useVaultBindings } from '@ologicos/sdk';

const vault = useVaultBindings(instance);
// rendu         : <CredentialSourcePicker vault={vault} />, et masquer les champs où vault.covers('<champ>')
// validation    : ne pas exiger un champ couvert ; bloquer l'envoi si vault.incomplete
// enregistrement: { ...body, ...vault.payload() }
// test          : { ...body, ...vault.testPayload() }   (résolu par le cœur, admin uniquement)
```
