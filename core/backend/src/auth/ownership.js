/**
 * Propriété et visibilité des ressources (instances, entrées du coffre-fort, bureaux).
 *  - `ownerId`    : identifiant (chaîne) de l'utilisateur propriétaire, `null` = système / administrateur ;
 *  - `visibility` : `'private'` (propriétaire + admin) ou `'shared'` (tous les utilisateurs autorisés, lecture et usage).
 * Un appel système (`user === null` : jobs, planificateur, MCP déjà autorisé, satellites) n'est jamais filtré.
 */
export const VISIBILITIES = ['private', 'shared'];
export const isVisibility = (v) => VISIBILITIES.includes(v);

const uid = (u) => String(u._id ?? u.id);

/** Visibilité effective d'une ressource : l'existant sans champ est considéré partagé (aucune régression). */
export const visibilityOf = (res) => (isVisibility(res?.visibility) ? res.visibility : 'shared');

export const isOwner = (user, res) => Boolean(user) && res?.ownerId != null && String(res.ownerId) === uid(user);

/** Lecture / usage. Une ressource invisible doit répondre 404 (indiscernable d'une ressource inexistante). */
export function canSee(user, res) {
  if (user === null || user === undefined) return true;
  if (user.role === 'admin') return true;
  return isOwner(user, res) || visibilityOf(res) === 'shared';
}

/** Modifier, supprimer, changer la visibilité : propriétaire ou administrateur (appel système inclus). */
export function canManage(user, res) {
  if (user === null || user === undefined) return true;
  return user.role === 'admin' || isOwner(user, res);
}

/** Filtre une liste pour un utilisateur ; `null` (système) renvoie la liste telle quelle. */
export const filterVisible = (user, list) => (user ? list.filter((r) => canSee(user, r)) : list);
