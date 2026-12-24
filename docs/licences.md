# Licences OlogicOS (Community / Pro / Enterprise)

> Réservé aux mainteneurs : `scripts-private/` est un sous-module git **privé** (`Ordi-Logic/OlogicOS-scripts-private`). Les contributeurs clonent sans `--recursive` ; le sous-module reste vide sans accès.

Clés signées Ed25519, vérifiées **100 % hors ligne** : aucun serveur d'activation.

## Éditeur (Ordi-Logic)
```bash
node scripts-private/generate-license.js --init-keys          # une seule fois ; clé privée dans scripts-private/secrets/ed25519-private.pem (0600)
# copier la clé publique affichée dans core/backend/src/licensing/publicKey.js (OFFICIAL_PUBLIC_KEY_PEM)
node scripts-private/generate-license.js --client "Clinique Saint-Charles" --tier pro --instances 25 --months 12
node scripts-private/generate-license.js --client "Ordi-Logic — Interne" --tier enterprise --instances -1 --perpetual
node scripts-private/generate-license.js --decode <clé>                       # contenu NON vérifié
node scripts-private/generate-license.js --verify <clé> --public-key pub.pem   # contrôle de signature
```
Options : `--features a,b,c`, `--support-months N`, `--key <pem>` (ou `OLOGIC_LICENSE_PRIVATE_KEY`), `--out <fichier>`.
Sauvegardez la clé privée **hors dépôt** : la perdre ou la régénérer (`--force`) invalide toutes les licences émises. Rotation : publier une version avec la nouvelle clé publique puis ré-émettre les licences.

## Activation
Dans **Paramètres système → Licence & Édition**, ou dès l'assistant de premier démarrage (étape 4 « Licence », facultative). L'assistant vérifie la clé sans l'enregistrer (`POST /api/system/setup/license`), puis `complete` l'active avant de créer les équipements, pour que le quota de l'édition s'applique. Si l'initialisation échoue, la licence est retirée avec le reste.

## Comportement
| État | Droits |
|---|---|
| Aucune clé (`community`) | 5 instances actives, aucune fonctionnalité réservée |
| `active` | plafond et fonctionnalités de la clé |
| `grace_period` (14 j après `expiresAt`) | droits inchangés, bandeau ambre dans Paramètres système |
| `expired` | limites Community pour les nouveaux ajouts ; instances existantes conservées |

Fonctionnalités (402 `LICENSE_FEATURE_REQUIRED` si absente) — seuls la **création / modification / nouvelle exécution** sont protégés ; lecture, suppression, supervision, alertes et escalades déjà configurées ne sont jamais coupées :

| Fonctionnalité | Protège |
|---|---|
| `ai-copilot` | `POST …/ologicos-copilot/instances/:id/chat` (nouvelles conversations) |
| `report-builder` | création/modification de modèles, clonage de préréglage, génération, aperçu (archives, exports et rapports planifiés existants inchangés) |
| `incident-escalation` | `POST/PUT …/incident-center/policies` (les politiques existantes continuent d'escalader) |
| `auto-updater` | modes de mise à jour automatiques (la mise à jour manuelle reste libre) |
| `integrations-pro` | création/duplication d'intégrations de stockage distant `s3`, `google-drive`, `sftp` (notifications et courriel libres) |
| `external-auth` | fournisseurs d'identité externes LDAP/AD et OIDC (Pro et Enterprise ; `docs/fournisseurs-identite.md`) |

Un module protège ses propres fonctions via `ctx.license.hasFeature()` (permission `license:read`) ; le cœur via `app.requireFeature()`.
Les instances des modules `singleton` ne comptent pas dans le quota.
