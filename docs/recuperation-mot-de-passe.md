# Récupération de mot de passe

Trois voies, pour les comptes **locaux**. Les comptes LDAP/OIDC passent par leur fournisseur d'identité ; les comptes de service sont gérés dans l'application Utilisateurs.

Dans tous les cas, les sessions et les postes de confiance du compte sont fermés, et **la 2FA reste exigée** à la connexion suivante.

## 1. « Mot de passe oublié ? » (courriel)
À configurer une fois :
1. *Paramètres système → Connecteurs & Intégrations* : une intégration courriel (SMTP) **par défaut** et active.
2. *Paramètres système → Général → URL publique* : l'adresse par laquelle les utilisateurs joignent OlogicOS (ex. `https://ologicos.example.com`). Les liens sont construits uniquement à partir de ce réglage, jamais de l'en-tête `Host`.

Tant que l'un des deux manque, le lien n'apparaît pas à l'écran de connexion. Le lien reçu expire après 30 minutes et ne sert qu'une fois. La réponse affichée est la même que le compte existe ou non ; un compte reçoit au plus un courriel toutes les 2 minutes.

## 2. Lien généré par un administrateur (sans courriel)
*Utilisateurs & groupes* → icône clé → **Générer un lien de réinitialisation**. Transmettez-le par un canal sûr : quiconque le détient peut choisir le mot de passe. Usage unique, valable 24 heures.

## 3. Commande sur le serveur (dernier recours)
Quand personne ne peut se connecter. Affiche une fois un mot de passe temporaire, à changer dans *Mon profil*.

```bash
npm run user:reset-password -- admin@example.com
# Docker
docker compose exec ologicos node core/backend/scripts/reset-password.js admin@example.com
```

`--disable-2fa` désactive aussi la 2FA (application d'authentification **et** codes de secours perdus). La commande exige la même configuration que le serveur (base MongoDB, `data/`).

Un lien émis devient caduc dès que le mot de passe, le courriel ou les droits du compte changent, ou après une déconnexion globale.

## API
Publiques, limitées par IP : `GET /api/auth/password/options` · `POST /api/auth/password/forgot` · `POST /api/auth/password/reset/check` · `POST /api/auth/password/reset`.
Admin : `POST /api/system/users/:id/password-reset-link`. Audit : `auth.password.reset_*`, `users.password_reset_link`.
