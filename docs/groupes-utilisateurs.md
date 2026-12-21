# Groupes d'utilisateurs et comptes de service

Application cœur **Utilisateurs & groupes** (admin seulement, fenêtre distincte des Paramètres système) : onglets **Utilisateurs** et **Groupes**. Toutes les routes `/api/system/users*` et `/api/system/groups*` exigent `requireRole('admin')` côté serveur.

## Groupes
- Collection `user_groups` : `{ id (UUID), name, nameKey, description, allowedModules, createdAt }`. Nom unique, insensible à la casse (409 `name_taken`).
- Un utilisateur appartient à **0..N groupes** (`users.groupIds`). Routes : `GET/POST /api/system/groups`, `PATCH/DELETE /api/system/groups/:id`, `PUT /api/system/groups/:id/members` (`{ add, remove }`). Un groupe ne confère **jamais** le rôle admin.
- **Modules autorisés effectifs** (`auth/groups.js`, `effectiveAllowedModules`) : admin → `*` ; compte à `*` → `*` ; sinon union de la liste du compte et de celles de ses groupes (un groupe à `*` donne `*`). Un compte sans groupe garde exactement sa liste. La valeur effective est posée sur `req.currentUser` (garde `authenticate`), sur les sockets (`events/gateway.js`), dans `ctx.users.resolve` et `ctx.sso.resolve` : `access.js` et `rbac.js` restent inchangés. Le résolveur met les groupes en cache 5 s ; les routes d'écriture l'invalident.
- Changer les droits d'un groupe, ses membres ou supprimer un groupe **révoque les sessions** des membres concernés.
- Suppression : 409 `group_in_use` si une instance de module le référence (`ologicosGroups`, `ssoGroups`) ; `?force=true` pour passer outre (l'accès des modules est alors retiré).

## Utilisation dans les modules serveur
- `smb-server` et `ftp-server` : champ `ologicosGroups` (CSV d'ids de groupes) en plus de `ologicosUsers`. Les membres **actifs** de chaque groupe s'ajoutent aux comptes listés (dédoublonnés) ; la liste est relue à chaque synchronisation (cycle de 10 s). Un groupe seul suffit pour le mode `ologicos`. Un identifiant de groupe invalide donne l'erreur `OLOGICOS_GROUP_ID`.
- `web-server` (SSO portail) : champ `ssoGroups` ; `ctx.sso.resolve`/`redeem` renvoient `groupIds`, `ssoAllowed` accepte un compte membre d'un groupe listé.
- API module : `ctx.users.resolveGroup(id)` → `{ id, name, memberIds }` (membres actifs) sous la permission existante `users:resolve` ; `ctx.users.resolve` renvoie aussi `serviceOnly` et `groupIds`.
- **Satellites** : le pont `users` ajoute l'opération `resolveGroup`, bornée aux groupes de `ologicosGroups` des instances du module hébergées par CE satellite ; les membres de ces groupes rejoignent les comptes que le satellite peut résoudre/vérifier (`service-gateway.js`, `allowedUsers`).

## Compte de service seulement (`serviceOnly`)
Case à cocher dans la fiche utilisateur. Le compte n'a **aucun accès à la console OlogicOS** : `POST /api/auth/login` et `/login/2fa` répondent le 401 générique `invalid_credentials` (audit `auth.login.failure`, `reason: service_only`), `/api/auth/refresh`, le garde JWT, les sockets le refusent aussi. Son mot de passe reste valable pour les services : `ctx.users.verifyPassword` (FTP) et le hash NT (SMB) fonctionnent. Le rôle est forcé à `viewer` et `allowedModules` à `[]` ; on ne peut pas convertir son propre compte. Changer le drapeau révoque les sessions existantes. **SSO portail** : un compte de service peut s'identifier auprès d'un site (ex. `web-server`) : sur l'écran de connexion de `/sso`, le lien « Se connecter avec un compte de service » appelle `POST /api/sso/service-login` (mot de passe vérifié, ticket à usage unique délivré directement, **aucune session de console** ; refusé si le compte a un 2FA ou n'est pas `serviceOnly` ; audit `sso.ticket`). Le site décide ensuite de l'admission selon `allowedModules` effectifs (groupes inclus).
