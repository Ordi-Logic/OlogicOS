// File d'attente des copies / déplacements. L'état vivant est en mémoire ; l'historique est persisté dans mod_file_manager_transfers.
import { randomUUID } from 'node:crypto';

const CONCURRENCY = 2;
const MAX_QUEUED = 200;
const KEEP = 100;
const join = (...p) => p.filter(Boolean).join('/');
const basename = (p) => String(p).split('/').filter(Boolean).pop() ?? '';
const fail = (code) => Object.assign(new Error(code), { code });

export function createTransfers(ctx) {
  const jobs = new Map(); // id → { view, caller, ac, done }
  const queue = [];
  let running = 0;
  const col = () => { try { return ctx.db?.collection?.('transfers') ?? null; } catch { return null; } };
  const persist = (view) => { Promise.resolve(col()?.updateOne({ _id: view.id }, { $set: view }, { upsert: true })).catch((e) => ctx.logger?.warn?.({ err: e.message }, 'Transfert non persisté')); };
  const emit = (job) => { if (job.view.userId) ctx.realtime.emitToUser(job.view.userId, 'file-manager.transfer', { ...job.view }); };

  async function run(job) {
    const v = job.view;
    v.status = 'running'; emit(job); persist(v);
    let src = null; let dst = null; let last = 0;
    try {
      // Les droits sont relus au démarrage du transfert, pas seulement à sa mise en file.
      dst = await ctx.storage.open(job.caller, v.to.storage, { write: true });
      for (let i = 0; i < v.items.length; i++) {
        const item = v.items[i];
        src = await ctx.storage.open(job.caller, v.from.storage, { write: v.move });
        const base = { files: v.files, bytes: v.bytes };
        const r = await ctx.storage.transfer(src, item.from, dst, item.to, {
          move: v.move, conflict: v.conflict, signal: job.ac.signal,
          onProgress: (p) => {
            v.files = base.files + p.files; v.bytes = base.bytes + p.bytes;
            v.current = { index: i, totalFiles: p.totalFiles, totalBytes: p.totalBytes, bytes: p.bytes };
            if (Date.now() - last > 400) { last = Date.now(); emit(job); }
          },
        });
        v.skipped += r.skipped;
        await src.close(); src = null;
      }
      v.status = 'done';
    } catch (e) {
      v.status = job.ac.signal.aborted ? 'cancelled' : 'failed';
      v.error = job.ac.signal.aborted ? 'ABORTED' : (e.code ?? 'FAILED');
    } finally {
      await src?.close().catch(() => {});
      await dst?.close().catch(() => {});
      v.current = null; v.endedAt = new Date().toISOString();
      emit(job); persist(v);
      ctx.events.emit('file-manager.operation', { action: v.move ? 'move' : 'copy', status: v.status, from: v.from.storage, to: v.to.storage, items: v.items.length, by: v.by }, { persist: true });
      job.resolve(v);
    }
  }

  function pump() {
    while (running < CONCURRENCY && queue.length) {
      const job = queue.shift();
      running++;
      run(job).finally(() => { running--; pump(); });
    }
  }
  function trim() {
    const finished = [...jobs.values()].filter((j) => j.view.endedAt);
    for (const j of finished.slice(0, Math.max(0, finished.length - KEEP))) jobs.delete(j.view.id);
  }

  return {
    async init() {
      // Un redémarrage coupe les transferts en cours : ils ne reprennent pas tout seuls.
      try { await col()?.updateMany({ status: { $in: ['queued', 'running'] } }, { $set: { status: 'interrupted', current: null } }); } catch (e) { ctx.logger?.warn?.({ err: e.message }, 'Historique des transferts indisponible'); }
    },
    /** items : [{ from, to }] avec `to` = chemin complet de destination. */
    start({ caller, userId = null, by, from, to, items, move = false, conflict = 'error' }) {
      if (queue.length >= MAX_QUEUED) throw fail('QUOTA');
      trim();
      let resolve;
      const done = new Promise((r) => { resolve = r; });
      const job = {
        caller, resolve, done, ac: new AbortController(),
        view: { id: randomUUID(), userId, by, move, conflict, from: { storage: from }, to: { storage: to }, items, status: 'queued', files: 0, bytes: 0, skipped: 0, current: null, error: null, createdAt: new Date().toISOString(), endedAt: null },
      };
      jobs.set(job.view.id, job);
      persist(job.view);
      queue.push(job);
      queueMicrotask(pump);
      return { view: { ...job.view }, done };
    },
    /** `owner` null = tous les transferts (admin). */
    async list(owner) {
      const live = [...jobs.values()].map((j) => ({ ...j.view }));
      const ids = new Set(live.map((v) => v.id));
      let old = [];
      try { old = (await col()?.find(owner ? { userId: owner } : {}).sort({ createdAt: -1 }).limit(KEEP).toArray()) ?? []; } catch { /* historique indisponible */ }
      return [...live, ...old.filter((d) => !ids.has(d.id)).map(({ _id, ...d }) => d)]
        .filter((v) => !owner || v.userId === owner)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, KEEP);
    },
    get: (id) => (jobs.has(id) ? { ...jobs.get(id).view } : null),
    cancel(id, owner) {
      const job = jobs.get(id);
      if (!job || (owner && job.view.userId !== owner)) throw fail('NOT_FOUND');
      job.ac.abort();
      const i = queue.indexOf(job);
      if (i >= 0) {
        queue.splice(i, 1);
        Object.assign(job.view, { status: 'cancelled', error: 'ABORTED', endedAt: new Date().toISOString() });
        emit(job); persist(job.view); job.resolve(job.view);
      }
    },
    itemsFor: (paths, dir) => paths.map((p) => ({ from: p, to: join(dir, basename(p)) })),
  };
}
