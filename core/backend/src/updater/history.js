const MAX_LOGS = 400;
const MAX_LINE = 600;

/** Historique des mises à jour (`system_update_history`, ou `collection` : lots de modules) ; repli en mémoire sans base (tests). */
export function createHistory({ db, collection = 'system_update_history' } = {}) {
  const col = db?.collection(collection) ?? null;
  const mem = [];
  let seq = 0;
  const strip = (d) => (d ? { ...d, id: String(d._id) } : null);
  return {
    async ensureIndexes() { await col?.createIndex({ startedAt: -1 }); },
    async start({ from, to, mode, trigger, actor, ...extra }) {
      const doc = { from, to, mode, trigger, actor: actor ?? null, startedAt: new Date(), finishedAt: null, durationMs: null, status: 'running', step: 'checking', steps: [], logs: [], ...extra };
      if (col) { const r = await col.insertOne(doc); return String(r.insertedId); }
      doc._id = `h${++seq}`; mem.push(doc); return doc._id;
    },
    async get(id) { if (!col) return strip(mem.find((d) => d._id === id)); const { ObjectId } = await import('mongodb'); return strip(await col.findOne({ _id: new ObjectId(id) })); },
    async update(id, { step, status, line }) {
      const now = new Date();
      const set = {}; const push = {};
      if (step) { set.step = step; push.steps = { step, at: now }; }
      if (status) { set.status = status; if (status !== 'running') set.finishedAt = now; }
      if (line) push.logs = { $each: [{ at: now, line: String(line).slice(0, MAX_LINE) }], $slice: -MAX_LOGS };
      if (col) {
        const { ObjectId } = await import('mongodb');
        const _id = new ObjectId(id);
        await col.updateOne({ _id }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(push).length ? { $push: push } : {}) });
        if (set.finishedAt) { const d = await col.findOne({ _id }); await col.updateOne({ _id }, { $set: { durationMs: d.finishedAt - d.startedAt } }); }
        return;
      }
      const d = mem.find((x) => x._id === id); if (!d) return;
      Object.assign(d, set);
      if (push.steps) d.steps.push(push.steps);
      if (line) { d.logs.push({ at: now, line: String(line).slice(0, MAX_LINE) }); d.logs = d.logs.slice(-MAX_LOGS); }
      if (set.finishedAt) d.durationMs = d.finishedAt - d.startedAt;
    },
    async list({ limit = 50, before } = {}) {
      const n = Math.min(Math.max(limit, 1), 200);
      if (col) return (await col.find(before ? { startedAt: { $lt: new Date(before) } } : {}).sort({ startedAt: -1 }).limit(n).toArray()).map(strip);
      return mem.filter((d) => !before || d.startedAt < new Date(before)).sort((a, b) => b.startedAt - a.startedAt).slice(0, n).map(strip);
    },
    /** Ferme les entrées restées « running » (crash en cours de pipeline). */
    async closeStale(status = 'failed') {
      if (col) await col.updateMany({ status: 'running' }, { $set: { status, finishedAt: new Date() } });
      else for (const d of mem) if (d.status === 'running') { d.status = status; d.finishedAt = new Date(); }
    },
  };
}
