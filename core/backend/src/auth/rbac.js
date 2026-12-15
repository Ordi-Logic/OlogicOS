import fp from 'fastify-plugin';
import { canAccessModule, isRestricted } from './access.js';
import { guardPath } from './route-path.js';

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
const MODULE_PATH = /^\/api\/modules\/([a-z][a-z0-9-]*)(?:\/|$|\?)/;

/**
 * Garde RBAC globale des routes de modules, indépendante du code de chaque module :
 *  - `viewer` : lecture seule — toute méthode non sûre sur /api/modules/* est refusée (403) ;
 *  - `allowedModules` : un utilisateur non-admin restreint n'accède qu'aux modules de sa liste (403 sinon).
 * S'exécute après le hook JWT (ordre d'enregistrement) ; les routes publiques de modules n'ont pas d'utilisateur : ignorées.
 */
export const rbacPlugin = fp(async (app, { registry }) => {
  app.addHook('onRequest', async (req, reply) => {
    const user = req.currentUser;
    if (!user) return;
    const path = guardPath(req);
    if (!path.startsWith('/api/modules/')) return;
    // Chemin non reconnu (encodage inhabituel…) : refusé pour un utilisateur restreint plutôt que laissé passer.
    const m = MODULE_PATH.exec(path);
    if (!m ? isRestricted(user) : !canAccessModule(user, m[1])) return reply.code(403).send({ error: 'forbidden', message: 'module non autorisé' });
    // Un module qui déclare `viewerWrite` gère lui-même la lecture seule du viewer (ex. Co-Pilote en mode « readonly »).
    if (user.role === 'viewer' && !READ.has(req.method) && !registry?.get(m?.[1])?.manifest?.viewerWrite) return reply.code(403).send({ error: 'forbidden', message: 'lecture seule' });
  });
}, { name: 'ologicos-rbac', dependencies: ['ologicos-auth'] });
