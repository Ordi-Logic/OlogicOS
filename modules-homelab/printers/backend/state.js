// État en mémoire par instance (dernier instantané, alertes actives) + persistance Mongo best-effort via ctx.db.
const states = new Map();
export const stateOf = (id) => {
  let s = states.get(id);
  if (!s) { s = { snapshot: null, lastAt: 0, active: new Set(), prevStatus: null, protocol: null, historyDay: null, purgeAt: 0, inflight: null }; states.set(id, s); }
  return s;
};
export const forget = (id) => states.delete(id);

export const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };
const warn = (ctx, what, e) => ctx.logger?.warn?.({ err: e?.code ?? 'db' }, `printers: ${what} ignoré`);

export async function persistSnapshot(ctx, id, snap) {
  try { await col(ctx, id, 'state')?.updateOne({ key: 'last' }, { $set: { value: snap, ts: new Date(snap.ts) } }, { upsert: true }); } catch (e) { warn(ctx, 'persistance', e); }
}

export async function loadLatest(ctx, id) {
  const s = stateOf(id);
  if (s.snapshot) return s.snapshot;
  try { const d = await col(ctx, id, 'state')?.findOne({ key: 'last' }); if (d?.value) { s.snapshot = d.value; return s.snapshot; } } catch { /* base indisponible */ }
  return null;
}

/** Dernier instantané de toutes les instances du module (lecture seule, sans secret). */
export async function loadAllLatest(ctx) {
  const out = new Map();
  try {
    const docs = await ctx.db.collection('state').find({ key: 'last' }).toArray();
    for (const d of docs) if (d.instanceId && d.value) out.set(String(d.instanceId), d.value);
  } catch { /* base indisponible : instance courante seule */ }
  return out;
}

const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
/** Un document par jour (upsert) : compteur de pages + niveaux de consommables. TTL 365 j porté par la collection déclarée. */
export async function persistHistory(ctx, id, snap) {
  const s = stateOf(id); const day = dayKey(new Date(snap.ts));
  try {
    const c = col(ctx, id, 'history');
    if (!c) return;
    await c.updateOne({ day }, { $set: {
      ts: new Date(`${day}T12:00:00Z`), day, pageCount: snap.pageCount,
      supplies: (snap.supplies ?? []).filter((x) => x.pct !== null).map((x) => ({ index: x.index, kind: x.kind, color: x.color, pct: x.pct })),
    } }, { upsert: true });
    s.historyDay = day;
  } catch (e) { warn(ctx, 'historique', e); }
}

export async function loadHistory(ctx, id, days = 30) {
  try {
    const since = new Date(Date.now() - Math.min(Math.max(days, 1), 365) * 86_400_000);
    const rows = await col(ctx, id, 'history')?.find({ ts: { $gte: since } }).sort({ ts: 1 }).limit(400).toArray();
    return (rows ?? []).map(({ day, pageCount, supplies }) => ({ day, pageCount, supplies }));
  } catch { return []; }
}

// ── Journal des travaux d'impression (collection non déclarée : TTL géré par purge périodique) ──
export async function recordJob(ctx, id, job) {
  try {
    const doc = { ...job, ts: job.ts ?? new Date() };
    const r = await col(ctx, id, 'jobs')?.insertOne(doc);
    return r?.insertedId ?? null;
  } catch (e) { warn(ctx, 'journal', e); return null; }
}
export async function updateJob(ctx, id, jobId, patch) {
  try { await col(ctx, id, 'jobs')?.updateOne({ _id: jobId }, { $set: patch }); } catch (e) { warn(ctx, 'journal', e); }
}
export async function listJobs(ctx, id, limit = 50) {
  try {
    const rows = await col(ctx, id, 'jobs')?.find({}).sort({ ts: -1 }).limit(Math.min(Math.max(limit, 1), 200)).toArray();
    return (rows ?? []).map((j) => ({ id: String(j._id), ts: j.ts, name: j.name, source: j.source, actor: j.actor ?? null, copies: j.copies, duplex: j.duplex, media: j.media, colorMode: j.colorMode, bytes: j.bytes, pages: j.pages ?? null, transport: j.transport, status: j.status, ippJobId: j.ippJobId ?? null, code: j.code ?? null }));
  } catch { return []; }
}
export async function pendingJobs(ctx, id) {
  try { return (await col(ctx, id, 'jobs')?.find({ status: 'submitted', transport: 'ipp', ts: { $gte: new Date(Date.now() - 3_600_000) } }).limit(20).toArray()) ?? []; } catch { return []; }
}
export async function purgeOld(ctx, id) {
  const s = stateOf(id);
  if (Date.now() - s.purgeAt < 3_600_000) return;
  s.purgeAt = Date.now();
  try { await col(ctx, id, 'jobs')?.deleteMany({ ts: { $lt: new Date(Date.now() - 90 * 86_400_000) } }); } catch (e) { warn(ctx, 'purge', e); }
}
