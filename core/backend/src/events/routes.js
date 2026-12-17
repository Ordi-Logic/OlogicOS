import { canAccessModule } from '../auth/access.js';

const q = (props) => ({ type: 'object', properties: props });
const idParam = { type: 'object', properties: { id: { type: 'string', maxLength: 40 } } };

/** API : journal d'événements (/api/events) et jobs planifiés (/api/jobs). */
export async function eventsRoutes(app, { eventsRepo, jobsRepo, scheduler, usersRepo }) {
  const writer = { preHandler: app.requireRole('admin', 'operator') };

  /** Ajoute `actor` (courriel du compte) aux événements dont `payload.by` est l'id d'un utilisateur existant. */
  async function withActors(events) {
    if (!usersRepo?.findById) return events;
    const ids = [...new Set(events.map((e) => e.payload?.by).filter((by) => typeof by === 'string' && by && by !== 'mcp'))];
    const emails = new Map(await Promise.all(ids.map(async (id) => [id, (await usersRepo.findById(id))?.email ?? null])));
    return events.map((e) => (emails.get(e.payload?.by) ? { ...e, actor: emails.get(e.payload.by) } : e));
  }

  if (eventsRepo) {
    app.get('/api/events', {
      schema: { querystring: q({ moduleId: { type: 'string' }, instanceId: { type: 'string' }, severity: { type: 'string' }, before: { type: 'string' }, limit: { type: 'integer' } }) },
    }, async (req) => withActors((await eventsRepo.list(req.query)).filter((e) => !e.moduleId || canAccessModule(req.currentUser, e.moduleId))));

    app.post('/api/events/:id/ack', { ...writer, schema: { params: idParam } }, async (req, reply) => {
      const found = await eventsRepo.findById(req.params.id);
      if (!found || (found.moduleId && !canAccessModule(req.currentUser, found.moduleId))) return reply.code(404).send({ error: 'not_found' });
      const ev = await eventsRepo.ack(req.params.id);
      return ev ? { ok: true } : reply.code(404).send({ error: 'not_found' });
    });
  }

  if (jobsRepo && scheduler) {
    const view = (j) => ({ ...j, id: String(j._id), _id: undefined, nextRunAt: scheduler.nextRun(j.instanceId, j.jobId) ?? j.nextRunAt });

    app.get('/api/jobs', { schema: { querystring: q({ moduleId: { type: 'string' }, instanceId: { type: 'string' } }) } },
      async (req) => (await jobsRepo.list(req.query)).filter((j) => canAccessModule(req.currentUser, j.moduleId)).map(view));

    app.patch('/api/jobs/:id', {
      preHandler: app.requireRole('admin'),
      schema: { params: idParam, body: { type: 'object', additionalProperties: false, properties: { enabled: { type: 'boolean' }, intervalMs: { type: 'integer' } } } },
    }, async (req) => view(await scheduler.updateJob(req.params.id, req.body)));

    app.post('/api/jobs/:id/run', { ...writer, schema: { params: idParam } }, async (req) => {
      const job = await jobsRepo.findById(req.params.id).catch(() => null);
      if (!job || !canAccessModule(req.currentUser, job.moduleId)) throw Object.assign(new Error('Job introuvable'), { statusCode: 404 });
      const { status, error, durationMs } = await scheduler.runNow(job.moduleId, job.jobId, job.instanceId);
      return { status, error, durationMs };
    });
  }
}
