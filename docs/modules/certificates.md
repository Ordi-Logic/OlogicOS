# Certificats (`modules-homelab/certificates`)

Émission et renouvellement de certificats TLS, rangés dans le coffre-fort. OlogicOS ≥ 0.35.0, maître seulement.

## Émetteurs (une instance chacun)

| `kind` | Certificats | Secrets conservés (chiffrés, base du module) |
| --- | --- | --- |
| `internal-ca` | signés par une autorité locale (10 ans), 397 jours au plus, noms et IP | clé de l'autorité |
| `selfsigned` | auto-signés, 825 jours au plus | aucun |
| `letsencrypt` | ACME `staging` ou `production` | clé de compte |

La clé privée d'un certificat n'est conservée que dans le coffre.

## Validation Let's Encrypt

- `dns-01` : TXT posé par les outils MCP de `domain-dns` ou `cloudflare`, avec les droits du demandeur (relus à chaque renouvellement : un compte désactivé arrête le renouvellement, `OWNER_UNAVAILABLE`). Propagation vérifiée par DNS-over-HTTPS (`cloudflare-dns.com`), 2 minutes au plus.
- `http-01` : `ctx.acmeChallenge` (port 80).
- `dns-manual` : commande conservée, validation à la demande.

## Utiliser un certificat

- Serveur Web, FTP, LDAP… : choisir le certificat du coffre dans l'instance.
- Traefik : option « Utiliser les certificats OlogicOS ».
- Interface OlogicOS : onglet « HTTPS de l'interface » (`docs/coffre-fort.md`).

Un opérateur qui n'est pas propriétaire de l'entrée ne peut la lier que si les cibles autorisées de l'entrée le permettent (règle du coffre) : un administrateur ou le demandeur du certificat le peuvent toujours.

## Renouvellement

Job toutes les 12 h : 30 jours avant l'échéance (dernier tiers pour les certificats courts), reprises espacées de 1 h à 24 h. Événements : `certificates.issued`, `renewed`, `renewal_failed`, `cert_expiring`, `manual_action_required`.
