# Licences OlogicOS (Community / Pro / Enterprise)

Clés signées Ed25519, vérifiées **100 % hors ligne** : aucun serveur d'activation.

## Éditeur (Ordi-Logic)
```bash
node scripts/generate-license.js --init-keys          # une seule fois ; clé privée dans ./secrets/ed25519-private.pem (0600)
# copier la clé publique affichée dans core/backend/src/licensing/publicKey.js (OFFICIAL_PUBLIC_KEY_PEM)
node scripts/generate-license.js --client "Clinique Saint-Charles" --tier pro --instances 25 --months 12
node scripts/generate-license.js --client "Ordi-Logic — Interne" --tier enterprise --instances -1 --perpetual
node scripts/generate-license.js --decode <clé>                       # contenu NON vérifié
node scripts/generate-license.js --verify <clé> --public-key pub.pem   # contrôle de signature
```
Options : `--features a,b,c`, `--support-months N`, `--key <pem>` (ou `OLOGIC_LICENSE_PRIVATE_KEY`), `--out <fichier>`.
Sauvegardez la clé privée **hors dépôt** : la perdre ou la régénérer (`--force`) invalide toutes les licences émises. Rotation : publier une version avec la nouvelle clé publique puis ré-émettre les licences.

## Comportement
| État | Droits |
|---|---|
| Aucune clé (`community`) | 5 instances actives, aucune fonctionnalité réservée |
| `active` | plafond et fonctionnalités de la clé |
| `grace_period` (14 j après `expiresAt`) | droits inchangés, bandeau ambre dans Paramètres système |
| `expired` | limites Community pour les nouveaux ajouts ; instances existantes conservées |

Fonctionnalités : `ai-copilot`, `report-builder`, `incident-escalation`, `auto-updater`, `integrations-pro`. Aujourd'hui le cœur applique `auto-updater` (modes de mise à jour automatiques) ; les modules et le hub d'intégrations peuvent protéger leurs fonctions via `ctx.license.hasFeature()` (permission `license:read`) ou `app.requireFeature()`.
Les instances des modules `singleton` ne comptent pas dans le quota.
