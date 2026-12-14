import { useAuth } from '../../auth/session';

/** Conditionnement d'affichage uniquement : le serveur reste seul juge des permissions. */
export const useAuthRoleLocal = (roles: string[]) => useAuth((s) => !!s.user && roles.includes(s.user.role));
