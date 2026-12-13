import { canAccessModule, isRestricted } from '../auth/access.js';

/** GET /api/system/scheduler-stats — JWT requis (hook global d'auth), lecture seule, tout rôle connecté (filtré par modules autorisés). */
export async function systemRoutes(app, { getHealth }) {
  app.get('/api/system/scheduler-stats', async (req) =>
    getHealth({ canAccess: (m) => canAccessModule(req.currentUser, m), includePool: !isRestricted(req.currentUser) }));
}
