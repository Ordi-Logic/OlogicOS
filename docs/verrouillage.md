# Verrouillage du portail

Deux verrous, **imposés par le serveur** : ils survivent au rechargement de la page et ne dépendent pas de l'interface.

| Verrou | Déclenchement | Ce qui reste possible |
|---|---|---|
| Kiosque (`kiosk`) | entrée en mode Kiosque (bouton, `?kiosk=true`, inactivité) | affichage du tableau de bord : lectures de `modules`, `instances`, `desktops`, `events` |
| Écran (`screen`) | menu « Verrouiller », `Ctrl+Alt+L`, inactivité | déverrouiller ou changer d'utilisateur |

Quitter le mode Kiosque demande toujours le mot de passe du compte.

## Inactivité
- Chaque utilisateur choisit le délai et l'action (verrouiller ou passer en Kiosque) dans **Préférences → Verrouillage automatique**.
- L'administrateur peut imposer un délai maximal : **Système → Sécurité** (`security.maxIdleMinutes`, 0 = sans contrainte). Il est pris en compte au prochain renouvellement de jeton (15 minutes au plus).
- Sur mobile (Pocket), l'action est toujours le verrouillage.

## Déverrouillage
- Compte local ou LDAP : mot de passe (le second facteur n'est pas redemandé). Compte OIDC : nouvelle connexion auprès du fournisseur.
- Cinq échecs révoquent la session : il faut se reconnecter.

## Fonctionnement
- Chaque session a un identifiant stable (`sid`), présent dans le jeton d'accès et la ligne `refresh_tokens`. Le verrou est dans `session_locks`.
- API : `POST /api/auth/lock { mode }`, `POST /api/auth/unlock { password }`. Une requête refusée reçoit `423 { error: 'locked', mode }`.
- En Kiosque, `requireRole` traite l'utilisateur comme un `viewer`, et les messages temps réel vers les modules sont refusés.
- Écran verrouillé : les événements du bus ne sont plus envoyés au navigateur. Les sockets restent connectés pour ne pas fermer les terminaux.
- Code : `core/backend/src/auth/session-lock.js`, `core/frontend/src/auth/{lock.ts,useIdleLock.ts,LockScreen.tsx}`.

## Limites
- L'inactivité est détectée par le navigateur ; les gestes faits à l'intérieur d'un contenu embarqué (iframe) ne comptent pas.
- En Kiosque, les lectures des modules ouvertes à tout rôle restent accessibles depuis les outils du navigateur.
- Comptes OIDC : la nouvelle saisie du mot de passe est demandée au fournisseur (`prompt=login`), qui reste seul juge de l'appliquer.
