# Serveur LDAP (module `ldap-server`, Enterprise)

Annuaire LDAPv3 **en lecture seule** qui permet à des systèmes tiers de s'authentifier avec les comptes OlogicOS. Joindre un PC Windows à un domaine est hors périmètre (il faudrait un contrôleur de domaine).

## Arbre

```
<baseDN>                      (défaut dc=ologicos,dc=local)
├─ ou=users   uid=<login>     inetOrgPerson, posixAccount, ldapPublicKey
└─ ou=groups  cn=<groupe>     groupOfNames + posixGroup
              cn=ologicos     groupe primaire (gidNumber = uidStart)
```

- Seuls les membres actifs des groupes choisis sont publiés ; l'arbre est rafraîchi toutes les 30 s, mais le groupe et l'état du compte sont revérifiés à chaque bind.
- `uid` = identifiant OlogicOS, sinon partie locale du courriel.
- `uidNumber` / `gidNumber` sont attribués une fois et jamais réutilisés.

## Protocole

Bind simple, search (portées base/one/sub, filtres and/or/not/égalité/sous-chaîne/présence/≥/≤, pagination RFC 2696), compare, unbind, StartTLS, WhoAmI, RootDSE. Écritures refusées (`unwillingToPerform`), SASL refusé, filtres à règle de correspondance jamais vrais. Un message est limité à 64 Ko.

## Droits

| Identité | Accès |
| :--- | :--- |
| Anonyme | RootDSE seulement |
| Compte de recherche (`bindDn`) | tout l'arbre |
| Utilisateur | sa propre fiche |

Un administrateur ou un opérateur qui a accès au module peut créer une instance et choisir les groupes publiés : n'accordez ce module (`allowedModules`) qu'aux personnes autorisées à lire cet annuaire.

## Mots de passe d'application

Cœur : `core/backend/src/auth/app-passwords.js`. Routes `/api/auth/app-passwords` (soi-même) et `/api/system/users/:id/app-passwords` (admin : consultation, révocation, création pour les comptes de service). 125 bits aléatoires, empreinte SHA-256 seule en base, 10 par compte, révoqués lors d'une réinitialisation du mot de passe.

## Réseau

Ports 389 (StartTLS) et 636 (LDAPS). En Docker, publier les deux ports. Maître seulement (pas de satellite).
