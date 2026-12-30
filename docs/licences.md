# Licences OlogicOS (Community / Pro / Enterprise)

> Réservé aux mainteneurs : `scripts-private/` est un sous-module git **privé** (`Ordi-Logic/OlogicOS-scripts-private`). Les contributeurs clonent sans `--recursive` ; le sous-module reste vide sans accès.

Clés signées Ed25519, vérifiées **100 % hors ligne** : les droits ne dépendent d'aucun serveur. L'instance s'[annonce en ligne](#annonce-en-ligne) au démarrage puis chaque jour ; la réponse peut lui remettre une clé signée.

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

## Annonce en ligne
Permet de remettre une licence à distance. Chaque base a un **identifiant unique** (UUID, document `_id: 'instance'` de `system_settings`), créé au premier démarrage. Il suit la base (sauvegarde, restauration, bascule vers un maître secondaire) : une copie de la base porte le même identifiant. Il est affiché dans **Paramètres système → Licence & Édition** avec le résultat du dernier envoi.

Au démarrage puis toutes les 24 h, `POST https://licensing.ordilogic.ca/api/v1/instances/checkin` :
```json
{
  "schema": 1,
  "product": "ologicos",
  "instanceId": "uuid v4",
  "version": "0.46.0",
  "installType": "docker | standalone | git",
  "hardware": { "cpuModel": "…", "cpuCount": 8, "memoryBytes": 17179869184, "platform": "linux", "arch": "x64" },
  "license": { "key": "OLOGIC-V1.…", "licenseId": "uuid", "tier": "pro", "state": "active", "expiresAt": "ISO 8601 | null" }
}
```
- `product` identifie le produit (`ologicos`), pour un service de licences commun à plusieurs produits.
- `license` vaut `null` sans clé enregistrée ; une clé expirée est transmise. Une clé illisible est transmise avec ses autres champs à `null` et `state: "community"`.
- Ni nom d'hôte, ni courriel, ni liste de modules (le serveur voit toutefois l'adresse IP publique de la connexion). En conteneur, processeur et mémoire sont ceux de l'hôte.
- Réponse : `2xx` suffit. Un `200 {"license": "OLOGIC-V1.…"}` remet une clé (attribuée dans OlogicLicensing, page **Instances**) : elle est vérifiée comme une saisie manuelle et appliquée seulement si sa date d'émission est postérieure à celle de la clé en place. Une clé refusée ou expirée est ignorée. L'activation est inscrite au journal d'audit. Une clé retirée avec **Désactiver** revient à l'annonce suivante tant qu'elle reste attribuée. Les redirections sont refusées.
- Échec : reprises à 1, 5 puis 30 minutes, puis abandon jusqu'à l'envoi suivant. Le démarrage n'est jamais retardé et **rien n'est écrit dans le journal** ; le dernier résultat reste visible dans Paramètres système.
- Désactivation : `OLOGICOS_LICENSING=off` (l'identifiant reste créé, rien n'est envoyé).
- Un satellite ou un maître en veille n'envoie rien.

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
| `report-builder` | création/modification de modèles, clonage de préréglage, génération, aperçu (archives, exports et rapports planifiés existants inchangés) |
| `incident-escalation` | `POST/PUT …/incident-center/policies` (les politiques existantes continuent d'escalader) |
| `auto-updater` | modes de mise à jour automatiques (la mise à jour manuelle reste libre) |
| `integrations-pro` | création/duplication d'intégrations de stockage distant `s3`, `google-drive`, `sftp` (notifications et courriel libres) |
| `external-auth` | fournisseurs d'identité externes LDAP/AD et OIDC (Pro et Enterprise ; `docs/fournisseurs-identite.md`) |

Un module protège ses propres fonctions via `ctx.license.hasFeature()` (permission `license:read`) ; le cœur via `app.requireFeature()`.
Les instances des modules `singleton` et `quotaExempt` (Co-Pilote) ne comptent pas dans le quota.
