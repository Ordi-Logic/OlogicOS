// Exécution asynchrone des sauvegardes (calquée sur file-manager/backend/transfers.js) : l'outil MCP rend la main dès le démarrage
// (ou après WAIT_MS si la sauvegarde se termine vite) et le suivi se fait par `get_backup_status`. L'état vivant est en mémoire,
// l'historique persisté dans la collection `backups` de l'instance. Aucun secret : seulement identifiants, dépôt, chemin, taille, code d'erreur.
import { randomUUID } from 'node:crypto';

export const WAIT_MS = 20_000; // une petite base se termine avant : le résultat est alors renvoyé directement
const CONCURRENCY = 2;
const MAX_QUEUED = 20;
const KEEP = 50;
const fail = (code) => Object.assign(new Error(code), { code });
const col = (ctx, id) => { try { return ctx.db?.forInstance(id).collection('backups') ?? null; } catch { return null; } };

export function createBackupJobs() {
  const jobs = new Map(); // id → { view, ctx, run, onDone, ac, done }
  const queue = [];
  let running = 0;

  const persist = (job) => { Promise.resolve(col(job.ctx, job.view.instanceId)?.updateOne({ id: job.view.id }, { $set: { ...job.view } }, { upsert: true })).catch((e) => job.ctx.logger?.warn?.({ err: e.message }, 'Sauvegarde non persistée')); };

  async function exec(job) {
    const v = job.view;
    Object.assign(v, { status: 'running', startedAt: new Date().toISOString() }); persist(job);
    try {
      // Le signal de la requête MCP est déjà terminé quand la sauvegarde continue en tâche de fond : on utilise celui du job.
      const jobCtx = Object.assign(Object.create(job.ctx), { signal: job.ac.signal });
      Object.assign(v, await job.run(jobCtx), { status: 'done' });
    } catch (e) {
      Object.assign(v, { status: 'failed', error: e?.code ?? 'error' });
    } finally {
      v.endedAt = new Date().toISOString();
      persist(job);
      try { await job.onDone?.({ ...v }); } catch { /* l'audit ne doit jamais casser la file */ }
      job.resolve({ ...v });
    }
  }
  function pump() {
    while (running < CONCURRENCY && queue.length) {
      const job = queue.shift(); running++;
      exec(job).finally(() => { running--; trim(); pump(); });
    }
  }
  function trim() {
    const finished = [...jobs.values()].filter((j) => j.view.endedAt);
    for (const j of finished.slice(0, Math.max(0, finished.length - KEEP))) jobs.delete(j.view.id);
  }

  return {
    /** run(jobCtx) → { storage?, path, bytes?, durationMs, location? } ; onDone(view) pour l'audit. Une seule sauvegarde active par base. */
    start(ctx, { instanceId, database, by = 'mcp', run, onDone }) {
      if (queue.length >= MAX_QUEUED) throw fail('QUOTA');
      for (const j of jobs.values()) if (!j.view.endedAt && j.view.instanceId === instanceId && j.view.database === database) throw fail('BUSY');
      let resolve;
      const done = new Promise((r) => { resolve = r; });
      const job = { ctx, run, onDone, resolve, ac: new AbortController(), view: { id: randomUUID(), instanceId, database, by, status: 'queued', error: null, createdAt: new Date().toISOString(), startedAt: null, endedAt: null } };
      jobs.set(job.view.id, job);
      persist(job);
      queue.push(job);
      queueMicrotask(pump);
      return { view: { ...job.view }, done };
    },
    /** Attend la fin du job au plus `ms` ; renvoie l'état courant sinon. */
    async waitFor(id, done, ms = WAIT_MS) {
      let timer;
      try { return await Promise.race([done, new Promise((r) => { timer = setTimeout(() => r({ ...jobs.get(id).view }), ms); })]); } finally { clearTimeout(timer); }
    },
    /** Un job `queued`/`running` absent de la mémoire (redémarrage) est `interrupted`. */
    async get(ctx, instanceId, id) {
      const live = jobs.get(id);
      if (live) return live.view.instanceId === instanceId ? { ...live.view } : null;
      let d = null;
      try { d = await col(ctx, instanceId)?.findOne({ id }); } catch { /* historique indisponible */ }
      if (!d) return null;
      const { _id, ...v } = d;
      return v.status === 'queued' || v.status === 'running' ? { ...v, status: 'interrupted' } : v;
    },
    async list(ctx, instanceId, limit = 10) {
      const live = [...jobs.values()].filter((j) => j.view.instanceId === instanceId).map((j) => ({ ...j.view }));
      const ids = new Set(live.map((v) => v.id));
      let old = [];
      try { old = (await col(ctx, instanceId)?.find({}).sort({ createdAt: -1 }).limit(limit).toArray()) ?? []; } catch { /* idem */ }
      return [...live, ...old.filter((d) => !ids.has(d.id)).map(({ _id, ...d }) => (d.status === 'queued' || d.status === 'running' ? { ...d, status: 'interrupted' } : d))]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
    },
  };
}

export const backupJobs = createBackupJobs();
export const summary = (v) => ({ backupId: v.id, status: v.status, database: v.database, ...(v.path ? { path: v.path } : {}), ...(v.storage ? { storage: v.storage } : {}), ...(v.location ? { location: v.location } : {}), ...(v.bytes != null ? { bytes: v.bytes } : {}), ...(v.durationMs != null ? { durationMs: v.durationMs } : {}), ...(v.error ? { error: v.error } : {}), createdAt: v.createdAt, endedAt: v.endedAt });
