/** Accès aux modules par utilisateur : l'admin voit tout ; `allowedModules: '*'` (défaut) = tout ; sinon liste blanche. */
export const restrictedSet = (user) => (!user || user.role === 'admin' || !Array.isArray(user.allowedModules) ? null : new Set(user.allowedModules));
export const canAccessModule = (user, moduleId) => { const s = restrictedSet(user); return !s || s.has(moduleId); };
export const isRestricted = (user) => restrictedSet(user) !== null;
