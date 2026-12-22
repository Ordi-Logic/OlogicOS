# CLAUDE.md — module `ceph`

Conventions locales (en plus du CLAUDE.md racine, qui prime).

- **Accès** : uniquement l'API REST du Manager (module dashboard) via `ctx.connectors.rest` ; aucun nouveau connecteur, aucun SSH. Login `POST api/auth` par le fournisseur `token` du connecteur (cache + un renouvellement sur 401) ; en-tête `Accept: application/vnd.ceph.api.v1.0+json`. TLS vérifié par défaut (`ignoreSslErrors` explicite, `caCert` optionnel).
- **Registre unique** : `backend/ops.js` (`READS`, `MUTATIONS`) alimente routes HTTP (`/instances/:id/r/:resource`, `/actions/:action`) et outils MCP (`mcp.js`). Ajouter une opération = une entrée dans `MUTATIONS` + un handler `action('…')` + l'outil dans `module.json` (`destructive` obligatoire).
- **Lecture seule par défaut** : `readOnlyMode !== false` refuse toute mutation (`assertWritable`). Suppressions : `confirm` doit répéter le nom exact (`V.confirmName`).
- **Entrées** : toujours via `validate.js` (listes blanches) ; segments d'URL encodés par `seg()`.
- **Secrets** : mot de passe dashboard chiffré (`credentialSlots`) ; clés cephx jamais renvoyées (`stripKey`) ; les clés S3 générées par la création d'un utilisateur RGW ne sont pas relayées. Erreurs = codes uniquement.
- **Événements** `ceph.<nom>` émis sur transition seulement (`collect.js`) ; état en mémoire (`state.js`), purgé par `onInstanceRemoved`/`onInstanceDisabled`.
- **Non couvert (v1)** : création de clés cephx, création d'images RBD, quotas RGW, sous-volumes CephFS en écriture — lecture ou suppression seulement.
- **UI** : `react`, `react-i18next`, `@ologicos/sdk` ; jetons `hud-*` ; textes dans `locales/{fr,en}.json`. Formulaire d'instance auto-généré depuis le schéma.
