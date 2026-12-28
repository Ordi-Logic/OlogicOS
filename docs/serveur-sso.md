# Serveur SSO (OpenID Connect et forward-auth)

OlogicOS peut identifier les utilisateurs d'autres applications avec leurs comptes OlogicOS (mot de passe, 2FA et fournisseurs
externes compris). Édition **Enterprise**, fonctionnalité de licence `sso-provider`. Code : `core/backend/src/auth/provider/`.
(Sens inverse, OlogicOS client d'un annuaire : `fournisseurs-identite.md`. Applications LDAP : module `ldap-server`.)

## Prérequis
- **URL publique** en HTTPS (*Paramètres système → Général*). C'est l'émetteur OIDC ; la changer oblige à reconfigurer les applications.
- Licence contenant `sso-provider`. Une clé Enterprise émise avant cette fonctionnalité doit être réémise.
- Derrière un reverse proxy : régler `TRUST_PROXY` (les limites de débit s'appliquent par adresse IP).

## Accès
*Paramètres système → Serveur SSO*. Chaque application liste ses groupes et utilisateurs autorisés. **Liste vide : personne**,
administrateurs compris. Modifier une application ou remplacer son secret coupe ses connexions en cours. Il n'y a pas d'écran de
consentement : seul un administrateur enregistre les applications.

## OpenID Connect
Saisir dans l'application l'URL de découverte `https://<ologicos>/.well-known/openid-configuration`, l'ID client et le secret
(affiché une seule fois). Flux « authorization code », PKCE S256 (obligatoire pour un client public), signature RS256.

| Portée | Claims |
|---|---|
| `openid` | `sub` |
| `email` | `email`, `email_verified` (faux sauf option par application) |
| `profile` | `name`, `preferred_username`, `locale`, `groups`, `ologicos_role` |
| `groups` | `groups`, `ologicos_role` |
| `offline_access` | jeton de rafraîchissement (30 jours, à usage unique) |

Exemple Grafana (URL de redirection : `https://grafana.example.com/login/generic_oauth`) :

```ini
[auth.generic_oauth]
enabled = true
name = OlogicOS
client_id = <ID client>
client_secret = <secret>
scopes = openid profile email offline_access
auth_url = https://sso.example.com/oauth/authorize
token_url = https://sso.example.com/oauth/token
api_url = https://sso.example.com/oauth/userinfo
use_pkce = true
```

## Forward-auth (applications sans SSO)
Le proxy interroge `GET /api/idp/forward/verify/<id>` : `200` avec `Remote-User`, `Remote-Email`, `Remote-Name`,
`Remote-Groups`, sinon `401` (`Location` = page de connexion) ou `302` avec `?redirect=1`. Le chemin `/_ologicos/<id>/` de
l'application doit être routé vers OlogicOS **sans** forward-auth.

> **Obligatoire** : l'application ne doit être joignable que par le proxy, et le proxy doit écraser les en-têtes `Remote-*`
> envoyés par le navigateur. Sinon n'importe qui peut se faire passer pour un autre.

### Traefik
```yaml
http:
  middlewares:
    ologicos:
      forwardAuth:
        address: "https://sso.example.com/api/idp/forward/verify/<id>?redirect=1"
        authResponseHeaders: [Remote-User, Remote-Email, Remote-Name, Remote-Groups]
  routers:
    app:
      rule: "Host(`app.example.com`)"
      middlewares: [ologicos]
      service: app
    app-sso:
      rule: "Host(`app.example.com`) && PathPrefix(`/_ologicos/<id>/`)"
      priority: 100
      service: ologicos
```

### Nginx
```nginx
location = /_auth {
    internal;
    proxy_pass https://sso.example.com/api/idp/forward/verify/<id>;
    proxy_method GET;
    proxy_ssl_server_name on;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header X-Original-URI $request_uri;
}
location /_ologicos/<id>/ {
    proxy_pass https://sso.example.com;
    proxy_ssl_server_name on;
}
location / {
    auth_request /_auth;
    auth_request_set $sso_user $upstream_http_remote_user;
    auth_request_set $sso_email $upstream_http_remote_email;
    auth_request_set $sso_name $upstream_http_remote_name;
    auth_request_set $sso_groups $upstream_http_remote_groups;
    auth_request_set $sso_login $upstream_http_location;
    error_page 401 = @sso_login;
    proxy_set_header Remote-User $sso_user;
    proxy_set_header Remote-Email $sso_email;
    proxy_set_header Remote-Name $sso_name;
    proxy_set_header Remote-Groups $sso_groups;
    proxy_pass http://app:80;
}
location @sso_login { return 302 $sso_login; }
```

### Caddy
```caddy
app.example.com {
    handle /_ologicos/<id>/* {
        reverse_proxy https://sso.example.com {
            header_up Host {upstream_hostport}
        }
    }
    handle {
        request_header -Remote-*
        forward_auth https://sso.example.com {
            uri /api/idp/forward/verify/<id>?redirect=1
            header_up Host {upstream_hostport}
            copy_headers Remote-User Remote-Email Remote-Name Remote-Groups
        }
        reverse_proxy app:80
    }
}
```

## Durée et révocation
Tout jeton reste lié à la session OlogicOS qui l'a créé. Déconnexion d'OlogicOS, session expirée, compte désactivé, mot de
passe changé ou accès retiré : `userinfo`, le rafraîchissement et le forward-auth sont refusés immédiatement. La session
qu'une application OIDC a créée chez elle dure en revanche jusqu'à sa propre expiration. Une session forward-auth dure au plus
12 h et est aussi bloquée tant que l'écran OlogicOS est verrouillé.

## Sécurité
Codes (60 s) et jetons : hachés en base (`idp_grants`, hors sauvegarde). Code ou refresh rejoué : toute la connexion est
révoquée. Clé de signature chiffrée par la clé maître, rechiffrée par `npm run crypto:rotate`. Journal d'audit : `sso.*`.

## Limites de cette version
Pas de SAML ; pas de CORS (applications entièrement dans le navigateur) ; `prompt=none` répond `login_required` ;
`prompt=login` et `max_age` sont ignorés ; `/oauth/logout` ne ferme pas la session OlogicOS ; pas de déconnexion propagée
aux applications ; la clé de signature n'a pas encore de renouvellement automatique.
