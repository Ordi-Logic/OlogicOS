// État en mémoire par instance + persistance Mongo best-effort (ctx.db) : le module reste fonctionnel sans base.
const MAX_INSTANCES = 200;
const MAX_JOBS = 200;
const states = new Map();

export function stateOf(id) {
  let s = states.get(id);
  if (!s) {
    if (states.size >= MAX_INSTANCES) states.delete(states.keys().next().value);
    s = { snapshot: null, lastAt: 0, running: null, dirty: false, failures: 0, prevStatus: null, prevStates: null, seenJobs: null, activeStores: new Set(), persisted: new Map(), seriesAt: 0, ingestAt: [], purgeAt: 0 };
    states.set(id, s);
  }
  return s;
}
export const forget = (id) => states.delete(id);
export { MAX_JOBS };

const col = (ctx, id, name) => { try { return ctx.db?.forInstance(id).collection(name) ?? null; } catch { return null; } };
const warn = (ctx, e) => ctx.logger?.warn?.({ err: e?.code ?? 'db' }, 'backup-monitor: persistance ignorée');
const clean = (d) => { const { _id, instanceId, ...r } = d; return r; };
const d = (v) => (v ? new Date(v) : null);
const iso = (v) => (v ? new Date(v).toISOString() : null);

export async function saveSnapshot(ctx, id, snap) {
  const st = stateOf(id);
  try {
    await col(ctx, id, 'state')?.updateOne({ key: 'last' }, { $set: { value: snap, ts: new Date(snap.ts) } }, { upsert: true });
    if (Date.now() - st.seriesAt > 600_000 && snap.datastores?.length) { // série de capacité : 1 point / 10 min
      st.seriesAt = Date.now();
      await col(ctx, id, 'snapshots')?.insertMany(snap.datastores.map((s) => ({ ts: new Date(snap.ts), store: s.store, usedPct: s.usedPct, usedB: s.usedB, dedupFactor: s.dedupFactor })));
    }
  } catch (e) { warn(ctx, e); }
}

export async function loadLatest(ctx, id) {
  const st = stateOf(id);
  if (st.snapshot) return st.snapshot;
  try {
    const doc = await col(ctx, id, 'state')?.findOne({ key: 'last' });
    if (doc?.value) { st.snapshot = doc.value; return st.snapshot; }
  } catch { /* base indisponible */ }
  return null;
}

/** Écrit les jobs nouveaux ou dont le statut a changé (upsert idempotent sur jobId). */
export async function saveJobs(ctx, id, jobs) {
  const st = stateOf(id);
  const c = col(ctx, id, 'jobs');
  if (!c) return;
  try {
    for (const j of jobs) {
      if (st.persisted.get(j.jobId) === j.status) continue;
      await c.updateOne({ jobId: j.jobId }, { $set: { ...j, startedAt: d(j.startedAt) ?? new Date(), endedAt: d(j.endedAt) } }, { upsert: true });
      st.persisted.set(j.jobId, j.status);
    }
    if (st.persisted.size > 2000) st.persisted = new Map([...st.persisted].slice(-1000));
  } catch (e) { warn(ctx, e); }
}

export async function loadJobs(ctx, id, { sinceMs = 0, status, kind, limit = 100 } = {}) {
  const c = col(ctx, id, 'jobs');
  if (!c) return null;
  try {
    const f = {};
    if (sinceMs) f.startedAt = { $gte: new Date(sinceMs) };
    if (status) f.status = status;
    if (kind) f.kind = kind;
    const rows = await c.find(f, { sort: { startedAt: -1 }, limit }).toArray();
    return rows.map((r) => ({ ...clean(r), startedAt: iso(r.startedAt), endedAt: iso(r.endedAt) }));
  } catch { return null; }
}

// Actifs « push » : la base fait foi (les collecteurs réseau, eux, vivent dans le snapshot).
export async function loadPushAssets(ctx, id) {
  try { return (await col(ctx, id, 'assets')?.find({}, { limit: 5000 }).toArray())?.map(clean) ?? []; } catch { return []; }
}
export async function savePushAsset(ctx, id, asset) {
  await col(ctx, id, 'assets')?.updateOne({ assetId: asset.assetId }, { $set: asset }, { upsert: true });
}
export async function forgetPushAsset(ctx, id, assetId) {
  return (await col(ctx, id, 'assets')?.deleteOne({ assetId }))?.deletedCount ?? 0;
}

export async function audit(ctx, instance, action, target, result, userId) {
  try {
    await col(ctx, instance.id, 'actions')?.insertOne({ ts: new Date(), user: userId ?? null, action, target, result });
  } catch { /* l'audit durable reste l'événement persisté */ }
  ctx.events.emit('backup-monitor.action', { action, target, result, by: userId ?? null }, { instanceId: instance.id, severity: 'info', persist: true });
}
