import { canAccessModule, isRestricted } from '../auth/access.js';

/** GET /api/system/scheduler-stats — JWT requis (hook global d'auth), lecture seule, tout rôle connecté (filtré par modules autorisés). */
export async function systemRoutes(app, { getHealth, getPerformance = null, loadSim = null }) {
  app.get('/api/system/scheduler-stats', async (req) =>
    getHealth({ canAccess: (m) => canAccessModule(req.currentUser, m), includePool: !isRestricted(req.currentUser) }));
  /** GET /api/system/performance — admin : télémétrie Node (lag, mémoire, CPU) + état du planificateur. */
  if (getPerformance) app.get('/api/system/performance', { preHandler: app.requireRole('admin') }, async () => getPerformance());
  if (loadSim) {
    const admin = { preHandler: app.requireRole('admin') };
    const audit = (req, action, meta, outcome = 'success') => app.audit?.(req, action, { target: { type: 'system', id: 'loadsim' }, outcome, meta });
    app.get('/api/system/performance/simulation', admin, async () => loadSim.status());
    app.post('/api/system/performance/simulate', admin, async (req, reply) => {
      const b = req.body ?? {};
      try {
        const out = await loadSim.start({ instances: b.instances, durationSec: b.durationSec ?? 60, intervalSec: b.intervalSec ?? 30 });
        audit(req, 'system.loadsim.start', { instances: b.instances, durationSec: b.durationSec ?? 60 });
        return reply.code(202).send(out);
      } catch (e) { return reply.code(e.statusCode ?? 500).send({ error: e.statusCode ? e.message : 'failed' }); }
    });
    app.delete('/api/system/performance/simulate', admin, async (req) => {
      const result = await loadSim.stop(); audit(req, 'system.loadsim.stop'); return { state: 'idle', result };
    });
  }
}
